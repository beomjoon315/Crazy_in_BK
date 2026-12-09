// 마니또 우편함 서버 — Express + PostgreSQL
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { db, pool, migrate } = require('./database');
const { createPersistence } = require('./backup');

const PORT = process.env.PORT || 3000;
const DEFAULT_REVEAL = process.env.DEFAULT_REVEAL || '2026-12-25';

const store = createPersistence({ db });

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
async function authUser(req) {
  const token = getBearer(req);
  if (!token) return null;
  const row = await db.prepare('SELECT user_id FROM sessions WHERE token = ?').get(token);
  if (!row) return null;
  return (await db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id)) || null;
}
async function requireUser(req, res) {
  const user = await authUser(req);
  if (!user) {
    res.status(401).json({ error: '로그인이 필요해요.' });
    return null;
  }
  return user;
}
async function issueToken(userId) {
  const token = crypto.randomBytes(24).toString('hex');
  await db.prepare('INSERT INTO sessions (token, user_id) VALUES (?, ?)').run(token, userId);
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
async function getAdminPw() {
  const row = await db.prepare("SELECT value FROM admin_settings WHERE key = 'pw_hash'").get();
  return row?.value || null;
}
async function setAdminPw(pw) {
  await db.prepare(
    "INSERT INTO admin_settings (key, value) VALUES ('pw_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(hashPw(pw));
}
async function authAdmin(req) {
  const token = getBearer(req);
  if (!token) return false;
  return !!(await db.prepare('SELECT token FROM admin_sessions WHERE token = ?').get(token));
}
async function issueAdminToken() {
  const token = crypto.randomBytes(24).toString('hex');
  await db.prepare('INSERT INTO admin_sessions (token) VALUES (?)').run(token);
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

const realtimeClients = new Set();
function publishRealtime(event) {
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const client of realtimeClients) {
    try {
      client.write(payload);
    } catch {
      realtimeClients.delete(client);
    }
  }
}

// ---------- app ----------
const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '20kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/events', async (req, res) => {
  const token = getBearer(req) || String(req.query.token || '');
  const session = token ? await db.prepare('SELECT user_id FROM sessions WHERE token = ?').get(token) : null;
  if (!session) return res.status(401).json({ error: '로그인이 필요해요.' });

  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.flushHeaders();
  res.write(': connected\n\n');
  realtimeClients.add(res);

  const heartbeat = setInterval(() => {
    if (!realtimeClients.has(res)) return;
    res.write(': heartbeat\n\n');
  }, 30_000);

  req.on('close', () => {
    clearInterval(heartbeat);
    realtimeClients.delete(res);
  });
});

app.get('/api/meta', (req, res) => {
  res.json({ colors: COLORS, stamps: STAMPS, themes: THEMES, defaultReveal: DEFAULT_REVEAL });
});

// 실명+비밀번호 로그인 / 최초 등록(우편함 생성)
app.post('/api/auth/login', rateLimit(20, 60_000), async (req, res) => {
  const name = clean(req.body.name, 20);
  const password = String(req.body.password ?? '');
  const theme = THEMES.includes(req.body.theme) ? req.body.theme : 'night';
  const revealAt = /^\d{4}-\d{2}-\d{2}$/.test(req.body.revealAt || '') ? req.body.revealAt : DEFAULT_REVEAL;

  if (!name) return res.status(400).json({ error: '실명을 입력해 주세요.' });
  if (password.length < 4) return res.status(400).json({ error: '비밀번호는 4자 이상이어야 해요.' });

  let user = await db.prepare('SELECT * FROM users WHERE LOWER(name) = LOWER(?)').get(name);
  let created = false;

  if (!user) {
    const id = newId();
    await db.prepare(
      `INSERT INTO users (id, name, pw_hash, theme, reveal_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))`
    ).run(id, name, hashPw(password), theme, revealAt);
    user = await db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    created = true;
  } else {
    if (!checkPw(password, user.pw_hash)) {
      return res.status(401).json({ error: '비밀번호가 맞지 않아요.' });
    }
    await db.prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`).run(user.id);
    user = await db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
  }

  const token = await issueToken(user.id);
  publishRealtime({ type: 'mailbox-updated', reason: 'login' });
  res.json({
    token,
    created,
    user: publicUser(user, user.id),
  });
});

app.post('/api/auth/logout', async (req, res) => {
  const token = getBearer(req);
  if (token) await db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.json({ ok: true });
});

app.get('/api/me', async (req, res) => {
  const user = await authUser(req);
  if (!user) return res.status(401).json({ error: '로그인이 필요해요.' });
  res.json({ user: publicUser(user, user.id) });
});

// 참여자 우편함 목록 — 내 우편함 맨 앞, 이후 최근 로그인 순
app.get('/api/mailboxes', async (req, res) => {
  const me = await requireUser(req, res);
  if (!me) return;

  const rows = await db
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
app.get('/api/mailboxes/:id', async (req, res) => {
  const me = await requireUser(req, res);
  if (!me) return;

  const box = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!box) return res.status(404).json({ error: '우편함을 찾을 수 없어요.' });

  const letters = await db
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
app.post('/api/mailboxes/:id/letters', rateLimit(8, 60_000), async (req, res) => {
  const me = await requireUser(req, res);
  if (!me) return;

  const box = await db.prepare('SELECT id FROM users WHERE id = ?').get(req.params.id);
  if (!box) return res.status(404).json({ error: '우편함을 찾을 수 없어요.' });
  if (box.id === me.id) return res.status(400).json({ error: '자신의 우편함에는 편지를 보낼 수 없어요.' });

  const content = clean(req.body.content, 1000);
  const color = COLORS.includes(req.body.color) ? req.body.color : COLORS[0];
  const stamp = STAMPS.includes(req.body.stamp) ? req.body.stamp : STAMPS[0];
  if (!content) return res.status(400).json({ error: '편지 내용을 적어 주세요.' });

  const r = await db
    .prepare(
      `INSERT INTO letters (recipient_id, sender_id, color, stamp, content) VALUES (?, ?, ?, ?, ?)`
    )
    .run(box.id, me.id, color, stamp, content);
  publishRealtime({ type: 'mailbox-updated', reason: 'letter' });
  res.json({ id: Number(r.lastInsertRowid) });
});

// 편지 읽기 — 우편함 주인 + 공개일 이후만 (발신자 실명 비공개)
app.get('/api/mailboxes/:id/letters/:lid', async (req, res) => {
  const me = await requireUser(req, res);
  if (!me) return;

  const box = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!box) return res.status(404).json({ error: '우편함을 찾을 수 없어요.' });
  if (box.id !== me.id) return res.status(403).json({ error: '편지는 우편함 주인만 읽을 수 있어요.' });
  if (!isRevealed(box)) return res.status(423).json({ error: `편지는 ${box.reveal_at}에 열 수 있어요!` });

  const letter = await db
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
app.get('/api/admin/status', async (req, res) => {
  res.json({ hasPassword: !!(await getAdminPw()), authenticated: await authAdmin(req) });
});

app.post('/api/admin/setup', rateLimit(5, 60_000), async (req, res) => {
  if (await getAdminPw()) return res.status(409).json({ error: '관리자 비밀번호가 이미 설정되어 있어요.' });
  const password = String(req.body.password ?? '');
  if (password.length < 4) return res.status(400).json({ error: '비밀번호는 4자 이상이어야 해요.' });
  await setAdminPw(password);
  const token = await issueAdminToken();
  res.json({ token });
});

app.post('/api/admin/login', rateLimit(10, 60_000), async (req, res) => {
  const stored = await getAdminPw();
  if (!stored) return res.status(400).json({ error: '먼저 관리자 비밀번호를 설정해 주세요.' });
  if (!checkPw(String(req.body.password ?? ''), stored)) {
    return res.status(401).json({ error: '비밀번호가 맞지 않아요.' });
  }
  res.json({ token: await issueAdminToken() });
});

app.post('/api/admin/password', rateLimit(10, 60_000), async (req, res) => {
  if (!(await authAdmin(req))) return res.status(403).json({ error: '관리자 로그인이 필요해요.' });
  const stored = await getAdminPw();
  if (!stored) return res.status(400).json({ error: '관리자 비밀번호가 없어요.' });
  const current = String(req.body.currentPassword ?? '');
  const next = String(req.body.newPassword ?? '');
  if (!checkPw(current, stored)) return res.status(401).json({ error: '현재 비밀번호가 맞지 않아요.' });
  if (next.length < 4) return res.status(400).json({ error: '새 비밀번호는 4자 이상이어야 해요.' });
  await setAdminPw(next);
  await db.prepare('DELETE FROM admin_sessions').run();
  const token = await issueAdminToken();
  res.json({ token });
});

app.post('/api/admin/logout', async (req, res) => {
  const token = getBearer(req);
  if (token) await db.prepare('DELETE FROM admin_sessions WHERE token = ?').run(token);
  res.json({ ok: true });
});

app.get('/api/admin/backup', async (req, res) => {
  if (!(await authAdmin(req))) return res.status(403).json({ error: '관리자 로그인이 필요해요.' });
  const s = await store.status();
  res.json({ savedAt: s.savedAt, users: s.users, letters: s.letters, snapshots: s.snapshots });
});

app.post('/api/admin/backup', async (req, res) => {
  if (!(await authAdmin(req))) return res.status(403).json({ error: '관리자 로그인이 필요해요.' });
  try {
    const s = await store.status();
    res.json({ savedAt: s.savedAt, users: s.users, letters: s.letters, snapshots: 0 });
  } catch (err) {
    console.error('[backup] 수동 백업 실패:', err.message);
    res.status(500).json({ error: '백업에 실패했어요.' });
  }
});

app.get('/api/admin/backup/download', async (req, res) => {
  if (!(await authAdmin(req))) return res.status(403).json({ error: '관리자 로그인이 필요해요.' });
  try {
    res.attachment('manito-backup.json').json(await store.exportPayload());
  } catch (err) {
    console.error('[backup] 다운로드 실패:', err.message);
    res.status(500).json({ error: '백업 파일을 만들지 못했어요.' });
  }
});

app.get('/api/admin/letters', async (req, res) => {
  if (!(await authAdmin(req))) return res.status(403).json({ error: '관리자 로그인이 필요해요.' });
  const q = clean(req.query.q, 40).toLowerCase();
  const rows = await db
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
    .all();
  const filteredRows = rows.filter((row) => {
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
    total: filteredRows.length,
    letters: filteredRows.map((row) => ({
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

app.delete('/api/admin/letters/:id', async (req, res) => {
  if (!(await authAdmin(req))) return res.status(403).json({ error: '관리자 로그인이 필요해요.' });

  if (!/^[1-9]\d*$/.test(req.params.id)) {
    return res.status(400).json({ error: '편지 번호가 올바르지 않아요.' });
  }
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id)) return res.status(400).json({ error: '편지 번호가 올바르지 않아요.' });

  const deleted = await db.prepare('DELETE FROM letters WHERE id = ? RETURNING id').get(id);
  if (!deleted) {
    return res.status(404).json({ error: '편지를 찾을 수 없어요.' });
  }

  publishRealtime({ type: 'mailbox-updated', reason: 'letter-deleted' });
  res.json({ ok: true });
});

app.get('/b/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

pool.on('error', (err) => {
  console.error('[database] PostgreSQL 연결 오류:', err.message);
});

migrate().then(() => {
  const server = app.listen(PORT, () => {
    console.log(`🎄 마니또 우편함: http://localhost:${PORT}`);
  });

  function shutdown() {
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  }
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}).catch(async (err) => {
  console.error('[database] PostgreSQL 초기화 실패:', err.message);
  await pool.end();
  process.exitCode = 1;
});
