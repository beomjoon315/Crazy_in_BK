// 회원·편지·관리자 설정을 디스크에 남기고, DB가 비면 되돌린다.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

function listDbBackups(backupDir) {
  if (!fs.existsSync(backupDir)) return [];
  return fs
    .readdirSync(backupDir)
    .filter((name) => name.startsWith('manito-') && name.endsWith('.db'))
    .map((name) => {
      const full = path.join(backupDir, name);
      return { full, mtime: fs.statSync(full).mtimeMs, size: fs.statSync(full).size };
    })
    .filter((row) => row.size > 0)
    .sort((a, b) => b.mtime - a.mtime);
}

function restoreDbFileIfMissing(dbPath, backupDir) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
  const missing = !fs.existsSync(dbPath) || fs.statSync(dbPath).size === 0;
  if (!missing) return false;
  const snaps = listDbBackups(backupDir);
  if (!snaps.length) return false;
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
  fs.copyFileSync(snaps[0].full, dbPath);
  console.log(`[backup] 빈 데이터베이스를 스냅샷으로 복구했습니다: ${path.basename(snaps[0].full)}`);
  return true;
}

function createPersistence({ db, backupDir, keep = 48 }) {
  fs.mkdirSync(backupDir, { recursive: true });
  let timer = null;

  function tableNames() {
    return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
  }

  function counts() {
    const names = tableNames();
    const countOf = (sql, table) => (names.has(table) ? db.prepare(sql).get().c : 0);
    return {
      users: countOf('SELECT COUNT(*) AS c FROM users', 'users'),
      letters: countOf('SELECT COUNT(*) AS c FROM letters', 'letters'),
      admin: countOf("SELECT COUNT(*) AS c FROM admin_settings WHERE key = 'pw_hash'", 'admin_settings'),
    };
  }

  function hasData(c = counts()) {
    return c.users > 0 || c.letters > 0 || c.admin > 0;
  }

  function rows(names, table) {
    return names.has(table) ? db.prepare(`SELECT * FROM ${table}`).all() : [];
  }

  function exportPayload() {
    const names = tableNames();
    const c = counts();
    return {
      savedAt: new Date().toISOString(),
      users: rows(names, 'users'),
      letters: rows(names, 'letters'),
      admin_settings: rows(names, 'admin_settings'),
      sessions: rows(names, 'sessions'),
      admin_sessions: rows(names, 'admin_sessions'),
      counts: c,
    };
  }

  function jsonPath() {
    return path.join(backupDir, 'latest.json');
  }

  function writeJsonMirror() {
    if (!hasData()) return null;
    const payload = exportPayload();
    const file = jsonPath();
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload));
    fs.renameSync(tmp, file);
    return payload;
  }

  function snapshotSqlite(reason) {
    if (!hasData()) return null;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeReason = String(reason || 'auto').replace(/[^a-z0-9_-]/gi, '').slice(0, 24) || 'auto';
    const dest = path.join(backupDir, `manito-${stamp}-${safeReason}.db`);
    const literal = dest.replace(/\\/g, '/').replace(/'/g, "''");
    db.exec(`VACUUM INTO '${literal}'`);
    const files = listDbBackups(backupDir);
    for (const old of files.slice(keep)) {
      try {
        fs.unlinkSync(old.full);
      } catch {
        /* 오래된 스냅샷 삭제 실패는 다음 주기에 다시 시도 */
      }
    }
    return dest;
  }

  function backupNow(reason) {
    const payload = writeJsonMirror();
    let file = null;
    try {
      file = snapshotSqlite(reason);
    } catch (err) {
      console.error('[backup] SQLite 스냅샷 실패:', err.message);
      if (!payload) throw err;
    }
    return {
      savedAt: payload?.savedAt || null,
      file,
      users: payload?.counts.users || 0,
      letters: payload?.counts.letters || 0,
      admin: payload?.counts.admin || 0,
    };
  }

  function schedule(reason = 'write') {
    try {
      writeJsonMirror();
    } catch (err) {
      console.error('[backup] JSON 저장 실패:', err.message);
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        snapshotSqlite(reason);
      } catch (err) {
        console.error('[backup] SQLite 스냅샷 실패:', err.message);
      }
    }, 1500);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function readLatestJson() {
    const file = jsonPath();
    if (!fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      console.error('[backup] latest.json 읽기 실패:', err.message);
      return null;
    }
  }

  function restoreFromJson(data) {
    const users = Array.isArray(data?.users) ? data.users : [];
    const letters = Array.isArray(data?.letters) ? data.letters : [];
    const admin = Array.isArray(data?.admin_settings) ? data.admin_settings : [];
    if (!users.length && !letters.length && !admin.length) return false;

    const insUser = db.prepare(
      `INSERT OR REPLACE INTO users (id, name, pw_hash, theme, reveal_at, last_login_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const insLetter = db.prepare(
      `INSERT OR REPLACE INTO letters (id, recipient_id, sender_id, color, stamp, content, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const insAdmin = db.prepare(
      `INSERT INTO admin_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    );
    const insSess = db.prepare(
      `INSERT OR IGNORE INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)`
    );
    const insAdminSess = db.prepare(
      `INSERT OR IGNORE INTO admin_sessions (token, created_at) VALUES (?, ?)`
    );
    const known = new Set(users.map((u) => u.id));

    db.exec('BEGIN');
    try {
      for (const u of users) {
        if (!u.id || !u.name || !u.pw_hash) continue;
        insUser.run(
          u.id,
          u.name,
          u.pw_hash,
          u.theme || 'night',
          u.reveal_at,
          u.last_login_at || u.created_at || new Date().toISOString(),
          u.created_at || new Date().toISOString()
        );
      }
      for (const l of letters) {
        const recipient = l.recipient_id || l.board_id;
        if (!recipient || !l.content) continue;
        insLetter.run(
          l.id ?? null,
          recipient,
          l.sender_id ?? null,
          l.color,
          l.stamp,
          l.content,
          l.created_at || new Date().toISOString()
        );
      }
      for (const a of admin) {
        if (!a.key) continue;
        insAdmin.run(a.key, a.value);
      }
      for (const s of data.sessions || []) {
        if (s.token && s.user_id && known.has(s.user_id)) insSess.run(s.token, s.user_id, s.created_at);
      }
      for (const s of data.admin_sessions || []) {
        if (s.token) insAdminSess.run(s.token, s.created_at);
      }
      db.exec('COMMIT');
      return true;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  function latestSnapshot() {
    return listDbBackups(backupDir)[0]?.full || null;
  }

  function payloadFromSnapshot(file) {
    const src = new DatabaseSync(file, { readOnly: true });
    try {
      const names = new Set(src.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
      const all = (table) => (names.has(table) ? src.prepare(`SELECT * FROM ${table}`).all() : []);
      return {
        savedAt: new Date().toISOString(),
        users: all('users'),
        letters: all('letters'),
        admin_settings: all('admin_settings'),
        sessions: all('sessions'),
        admin_sessions: all('admin_sessions'),
      };
    } finally {
      src.close();
    }
  }

  function mirror() {
    return writeJsonMirror();
  }

  function status() {
    const data = readLatestJson();
    const adminCount =
      data?.counts?.admin ??
      ((data?.admin_settings || []).some((row) => row.key === 'pw_hash') ? 1 : 0);
    return {
      savedAt: data?.savedAt || null,
      users: data?.counts?.users ?? data?.users?.length ?? 0,
      letters: data?.counts?.letters ?? data?.letters?.length ?? 0,
      admin: adminCount,
      snapshots: listDbBackups(backupDir).length,
    };
  }

  return {
    counts,
    hasData,
    backupNow,
    schedule,
    readLatestJson,
    restoreFromJson,
    latestSnapshot,
    payloadFromSnapshot,
    mirror,
    status,
    jsonPath,
    snapshotSqlite,
  };
}

module.exports = { createPersistence, restoreDbFileIfMissing };
