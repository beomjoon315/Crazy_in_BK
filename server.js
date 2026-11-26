// 마니또 우편함 서버 — Express + Node 내장 SQLite
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'manito.db');
const DEFAULT_REVEAL = process.env.DEFAULT_REVEAL || '2026-12-25';

const db = new DatabaseSync(DB_PATH);

function migrate() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      pw_hash TEXT NOT NULL,
      theme TEXT NOT NULL DEFAULT 'night',
      reveal_at TEXT NOT NULL,
      last_login_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS admin_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_sessions (
      token TEXT PRIMARY KEY,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;

  // 구 boards → users 1회 이전
  if (tables.includes('boards') && userCount === 0) {
    const boards = db.prepare('SELECT * FROM boards').all();
    const ins = db.prepare(
      `INSERT OR IGNORE INTO users (id, name, pw_hash, theme, reveal_at, last_login_at, created_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'), ?)`
    );
    for (const b of boards) {
      ins.run(b.id, b.owner_name, b.pw_hash, b.theme || 'night', b.reveal_at, b.created_at || new Date().toISOString());
    }
  }

  // letters 스키마: recipient_id + sender_id
  const letterInfo = tables.includes('letters')
    ? db.prepare('PRAGMA table_info(letters)').all().map((c) => c.name)
    : [];

  const needRebuild =
    !tables.includes('letters') ||
    !letterInfo.includes('recipient_id') ||
    !letterInfo.includes('sender_id');

  if (needRebuild) {
    db.exec('DROP TABLE IF EXISTS letters_new');
    db.exec(`
      CREATE TABLE letters_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        recipient_id TEXT NOT NULL REFERENCES users(id),
        sender_id TEXT REFERENCES users(id),
        color TEXT NOT NULL,
        stamp TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    if (tables.includes('letters') && letterInfo.includes('board_id')) {
      db.exec(`
        INSERT INTO letters_new (id, recipient_id, sender_id, color, stamp, content, created_at)
        SELECT id, board_id, NULL, color, stamp, content, created_at FROM letters;
      `);
    } else if (tables.includes('letters') && letterInfo.includes('recipient_id')) {
      const senderSel = letterInfo.includes('sender_id') ? 'sender_id' : 'NULL';
      db.exec(`
        INSERT INTO letters_new (id, recipient_id, sender_id, color, stamp, content, created_at)
        SELECT id, recipient_id, ${senderSel}, color, stamp, content, created_at FROM letters;
      `);
    }
    db.exec('DROP TABLE IF EXISTS letters');
    db.exec('ALTER TABLE letters_new RENAME TO letters');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_letters_recipient ON letters(recipient_id);
    CREATE INDEX IF NOT EXISTS idx_users_last_login ON users(last_login_at);
  `);

  // 구 sessions(board_id) 정리
  const sessCols = db.prepare('PRAGMA table_info(sessions)').all().map((c) => c.name);
  if (sessCols.includes('board_id') && !sessCols.includes('user_id')) {
    db.exec('DROP TABLE sessions');
    db.exec(`
      CREATE TABLE sessions (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  }

  if (tables.includes('boards')) db.exec('DROP TABLE IF EXISTS boards');
}

migrate();

const COLORS = ['red', 'green', 'gold', 'blue', 'pink', 'white'];
const STAMPS = ['🎄', '⛄', '🎁', '🦌', '⭐', '🔔', '🧦', '🍪', '❄️', '🕯️', '🍫', '💌'];
const THEMES = ['night', 'snow', 'cocoa'];

// ---------- helpers ----------
function hashPw(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 32).toString('hex');
  return `${salt}:${hash}`;
}
function checkPw(pw, stored) {
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(pw, salt, 32);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
}
function newId() {
  const abc = 'abcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (const b of crypto.randomBytes(8)) s += abc[b % abc.length];
  return s;
}
function clean(str, max) {
  return String(str ?? '').trim().slice(0, max);
}
function isRevealed(user) {
  return Date.now() >= new Date(`${user.reveal_at}T00:00:00+09:00`).getTime();
}
function getBearer(req) {
  return (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
}
function authUser(req) {
  const token = getBearer(req);
  if (!token) return null;
  const row = db.prepare('SELECT user_id FROM sessions WHERE token = ?').get(token);
  if (!row) return null;
  return db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id) || null;
}
function requireUser(req, res) {
  const user = authUser(req);
  if (!user) {
    res.status(401).json({ error: '로그인이 필요해요.' });
    return null;
  }
  return user;
}
function issueToken(userId) {
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id) VALUES (?, ?)').run(token, userId);
  return token;
}
function publicUser(u, meId) {
  return {
    id: u.id,
    name: u.name,
    theme: u.theme,
    revealAt: u.reveal_at,
    revealed: isRevealed(u),
    lastLoginAt: u.last_login_at,
    isMine: meId ? u.id === meId : false,
    letterCount: u.letter_count ?? undefined,
  };
}
function getAdminPw() {
  const row = db.prepare("SELECT value FROM admin_settings WHERE key = 'pw_hash'").get();
  return row?.value || null;
}
function setAdminPw(pw) {
  db.prepare(
    "INSERT INTO admin_settings (key, value) VALUES ('pw_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(hashPw(pw));
}
function authAdmin(req) {
  const token = getBearer(req);
  if (!token) return false;
  return !!db.prepare('SELECT token FROM admin_sessions WHERE token = ?').get(token);
}
function issueAdminToken() {
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO admin_sessions (token) VALUES (?)').run(token);
  return token;
}

const hits = new Map();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const key = `${req.ip}:${req.path}`;
    const now = Date.now();
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) return res.status(429).json({ error: '잠시 후 다시 시도해 주세요.' });
    arr.push(now);
    hits.set(key, arr);
    next();
  };
}

// ---------- app ----------
const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '20kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/meta', (req, res) => {
  res.json({ colors: COLORS, stamps: STAMPS, themes: THEMES, defaultReveal: DEFAULT_REVEAL });
});

// 실명+비밀번호 로그인 / 최초 등록(우편함 생성)
app.post('/api/auth/login', rateLimit(20, 60_000), (req, res) => {
  const name = clean(req.body.name, 20);
  const password = String(req.body.password ?? '');
  const theme = THEMES.includes(req.body.theme) ? req.body.theme : 'night';
  const revealAt = /^\d{4}-\d{2}-\d{2}$/.test(req.body.revealAt || '') ? req.body.revealAt : DEFAULT_REVEAL;

  if (!name) return res.status(400).json({ error: '실명을 입력해 주세요.' });
  if (password.length < 4) return res.status(400).json({ error: '비밀번호는 4자 이상이어야 해요.' });

  let user = db.prepare('SELECT * FROM users WHERE name = ? COLLATE NOCASE').get(name);
  let created = false;

  if (!user) {
    const id = newId();
    db.prepare(
      `INSERT INTO users (id, name, pw_hash, theme, reveal_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))`
    ).run(id, name, hashPw(password), theme, revealAt);
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    created = true;
  } else {
    if (!checkPw(password, user.pw_hash)) {
      return res.status(401).json({ error: '비밀번호가 맞지 않아요.' });
    }
    db.prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`).run(user.id);
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
  }

  res.json({
    token: issueToken(user.id),
    created,
    user: publicUser(user, user.id),
  });
});

app.post('/api/auth/logout', (req, res) => {
  const token = getBearer(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const user = authUser(req);
  if (!user) return res.status(401).json({ error: '로그인이 필요해요.' });
  res.json({ user: publicUser(user, user.id) });
});

// 참여자 우편함 목록 — 내 우편함 맨 앞, 이후 최근 로그인 순
app.get('/api/mailboxes', (req, res) => {
  const me = requireUser(req, res);
  if (!me) return;

  const rows = db
    .prepare(
      `SELECT u.*,
              (SELECT COUNT(*) FROM letters l WHERE l.recipient_id = u.id) AS letter_count
       FROM users u
       ORDER BY CASE WHEN u.id = ? THEN 0 ELSE 1 END, u.last_login_at DESC`
    )
    .all(me.id);

  res.json({
    me: publicUser(me, me.id),
    mailboxes: rows.map((u) => ({
      ...publicUser(u, me.id),
      letterCount: Number(u.letter_count),
    })),
  });
});

// 우편함 상세 (로그인 필요) — 편지 내용은 포함하지 않음
app.get('/api/mailboxes/:id', (req, res) => {
  const me = requireUser(req, res);
  if (!me) return;

  const box = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!box) return res.status(404).json({ error: '우편함을 찾을 수 없어요.' });

  const letters = db
    .prepare(
      `SELECT id, color, stamp, created_at FROM letters WHERE recipient_id = ? ORDER BY id`
    )
    .all(box.id);

  res.json({
    ...publicUser(box, me.id),
    letters: letters.map((l) => ({
      id: l.id,
      color: l.color,
      stamp: l.stamp,
      createdAt: l.created_at,
      label: '익명',
    })),
  });
});

// 익명 편지 쓰기 (로그인 참여자만)
app.post('/api/mailboxes/:id/letters', rateLimit(8, 60_000), (req, res) => {
  const me = requireUser(req, res);
  if (!me) return;

  const box = db.prepare('SELECT id FROM users WHERE id = ?').get(req.params.id);
  if (!box) return res.status(404).json({ error: '우편함을 찾을 수 없어요.' });
  if (box.id === me.id) return res.status(400).json({ error: '자신의 우편함에는 편지를 보낼 수 없어요.' });

  const content = clean(req.body.content, 1000);
  const color = COLORS.includes(req.body.color) ? req.body.color : COLORS[0];
  const stamp = STAMPS.includes(req.body.stamp) ? req.body.stamp : STAMPS[0];
  if (!content) return res.status(400).json({ error: '편지 내용을 적어 주세요.' });

  const r = db
    .prepare(
      `INSERT INTO letters (recipient_id, sender_id, color, stamp, content) VALUES (?, ?, ?, ?, ?)`
    )
    .run(box.id, me.id, color, stamp, content);
  res.json({ id: Number(r.lastInsertRowid) });
});

// 편지 읽기 — 우편함 주인 + 공개일 이후만 (발신자 실명 비공개)
app.get('/api/mailboxes/:id/letters/:lid', (req, res) => {
  const me = requireUser(req, res);
  if (!me) return;

  const box = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!box) return res.status(404).json({ error: '우편함을 찾을 수 없어요.' });
  if (box.id !== me.id) return res.status(403).json({ error: '편지는 우편함 주인만 읽을 수 있어요.' });
  if (!isRevealed(box)) return res.status(423).json({ error: `편지는 ${box.reveal_at}에 열 수 있어요!` });

  const letter = db
    .prepare(
      `SELECT id, color, stamp, content, created_at FROM letters WHERE id = ? AND recipient_id = ?`
    )
    .get(Number(req.params.lid), box.id);
  if (!letter) return res.status(404).json({ error: '편지를 찾을 수 없어요.' });

  res.json({
    id: letter.id,
    color: letter.color,
    stamp: letter.stamp,
    content: letter.content,
    createdAt: letter.created_at,
    from: '익명의 마니또',
  });
});

// ---------- admin ----------
app.get('/api/admin/status', (req, res) => {
  res.json({ hasPassword: !!getAdminPw(), authenticated: authAdmin(req) });
});

app.post('/api/admin/setup', rateLimit(5, 60_000), (req, res) => {
  if (getAdminPw()) return res.status(409).json({ error: '관리자 비밀번호가 이미 설정되어 있어요.' });
  const password = String(req.body.password ?? '');
  if (password.length < 4) return res.status(400).json({ error: '비밀번호는 4자 이상이어야 해요.' });
  setAdminPw(password);
  res.json({ token: issueAdminToken() });
});

app.post('/api/admin/login', rateLimit(10, 60_000), (req, res) => {
  const stored = getAdminPw();
  if (!stored) return res.status(400).json({ error: '먼저 관리자 비밀번호를 설정해 주세요.' });
  if (!checkPw(String(req.body.password ?? ''), stored)) {
    return res.status(401).json({ error: '비밀번호가 맞지 않아요.' });
  }
  res.json({ token: issueAdminToken() });
});

app.post('/api/admin/password', rateLimit(10, 60_000), (req, res) => {
  if (!authAdmin(req)) return res.status(403).json({ error: '관리자 로그인이 필요해요.' });
  const stored = getAdminPw();
  if (!stored) return res.status(400).json({ error: '관리자 비밀번호가 없어요.' });
  const current = String(req.body.currentPassword ?? '');
  const next = String(req.body.newPassword ?? '');
  if (!checkPw(current, stored)) return res.status(401).json({ error: '현재 비밀번호가 맞지 않아요.' });
  if (next.length < 4) return res.status(400).json({ error: '새 비밀번호는 4자 이상이어야 해요.' });
  setAdminPw(next);
  db.prepare('DELETE FROM admin_sessions').run();
  res.json({ token: issueAdminToken() });
});

app.post('/api/admin/logout', (req, res) => {
  const token = getBearer(req);
  if (token) db.prepare('DELETE FROM admin_sessions WHERE token = ?').run(token);
  res.json({ ok: true });
});

app.get('/api/admin/letters', (req, res) => {
  if (!authAdmin(req)) return res.status(403).json({ error: '관리자 로그인이 필요해요.' });
  const q = clean(req.query.q, 40).toLowerCase();
  const rows = db
    .prepare(
      `SELECT l.id, l.color, l.stamp, l.content, l.created_at,
              l.recipient_id, l.sender_id,
              r.name AS recipient_name,
              s.name AS sender_name
       FROM letters l
       JOIN users r ON r.id = l.recipient_id
       LEFT JOIN users s ON s.id = l.sender_id
       ORDER BY l.id DESC`
    )
    .all()
    .filter((row) => {
      if (!q) return true;
      const sender = (row.sender_name || '').toLowerCase();
      const recipient = (row.recipient_name || '').toLowerCase();
      return (
        sender.includes(q) ||
        recipient.includes(q) ||
        row.recipient_id.toLowerCase().includes(q) ||
        row.content.toLowerCase().includes(q)
      );
    });

  res.json({
    total: rows.length,
    letters: rows.map((row) => ({
      id: row.id,
      sender: row.sender_name || '(알 수 없음)',
      recipient: row.recipient_name,
      boardId: row.recipient_id,
      color: row.color,
      stamp: row.stamp,
      content: row.content,
      createdAt: row.created_at,
    })),
  });
});

app.get('/b/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

app.listen(PORT, () => console.log(`🎄 마니또 우편함: http://localhost:${PORT}`));
