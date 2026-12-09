const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { pool, migrate } = require('../database');

function readRows(source, tables, table) {
  return tables.has(table) ? source.prepare(`SELECT * FROM ${table}`).all() : [];
}

async function importSqlite() {
  const file = path.resolve(process.env.DB_PATH || 'manito.db');
  if (!fs.existsSync(file)) throw new Error(`SQLite 파일을 찾을 수 없습니다: ${file}`);

  const source = new DatabaseSync(file, { readOnly: true });
  const tables = new Set(
    source.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(({ name }) => name)
  );
  const legacyBoards = readRows(source, tables, 'boards');
  const users = readRows(source, tables, 'users');
  const importedUsers = users.length
    ? users
    : legacyBoards.map((board) => ({ ...board, name: board.owner_name }));
  const knownUsers = new Set(
    importedUsers.filter((user) => user.id && user.name && user.pw_hash).map((user) => user.id)
  );
  const letters = readRows(source, tables, 'letters');
  const adminSettings = readRows(source, tables, 'admin_settings');
  const sessions = readRows(source, tables, 'sessions');
  const adminSessions = readRows(source, tables, 'admin_sessions');
  source.close();

  await migrate();
  const client = await pool.connect();
  const imported = { users: 0, letters: 0, adminSettings: 0, sessions: 0, adminSessions: 0 };

  try {
    await client.query('BEGIN');
    for (const user of importedUsers) {
      if (!user.id || !user.name || !user.pw_hash) continue;
      const result = await client.query(
        `INSERT INTO users (id, name, pw_hash, theme, reveal_at, last_login_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO NOTHING`,
        [
          user.id,
          user.name,
          user.pw_hash,
          user.theme || 'night',
          user.reveal_at || process.env.DEFAULT_REVEAL || '2026-12-25',
          user.last_login_at || user.created_at || new Date().toISOString(),
          user.created_at || new Date().toISOString(),
        ]
      );
      imported.users += result.rowCount;
    }

    for (const letter of letters) {
      const recipient = letter.recipient_id || letter.board_id;
      if (!knownUsers.has(recipient) || !letter.content) continue;
      const result = await client.query(
        `INSERT INTO letters (id, recipient_id, sender_id, color, stamp, content, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO NOTHING`,
        [
          letter.id,
          recipient,
          knownUsers.has(letter.sender_id) ? letter.sender_id : null,
          letter.color || 'red',
          letter.stamp || '🎄',
          letter.content,
          letter.created_at || new Date().toISOString(),
        ]
      );
      imported.letters += result.rowCount;
    }

    for (const setting of adminSettings) {
      if (!setting.key) continue;
      const result = await client.query(
        `INSERT INTO admin_settings (key, value) VALUES ($1, $2)
         ON CONFLICT (key) DO NOTHING`,
        [setting.key, setting.value]
      );
      imported.adminSettings += result.rowCount;
    }

    for (const session of sessions) {
      const userId = session.user_id || session.board_id;
      if (!session.token || !knownUsers.has(userId)) continue;
      const result = await client.query(
        `INSERT INTO sessions (token, user_id, created_at) VALUES ($1, $2, $3)
         ON CONFLICT (token) DO NOTHING`,
        [session.token, userId, session.created_at || new Date().toISOString()]
      );
      imported.sessions += result.rowCount;
    }

    for (const session of adminSessions) {
      if (!session.token) continue;
      const result = await client.query(
        `INSERT INTO admin_sessions (token, created_at) VALUES ($1, $2)
         ON CONFLICT (token) DO NOTHING`,
        [session.token, session.created_at || new Date().toISOString()]
      );
      imported.adminSessions += result.rowCount;
    }

    await client.query(`
      SELECT setval(
        pg_get_serial_sequence('letters', 'id'),
        COALESCE((SELECT MAX(id) FROM letters), 1),
        EXISTS (SELECT 1 FROM letters)
      )
    `);
    await client.query('COMMIT');
    console.log(`SQLite 데이터를 PostgreSQL로 가져왔습니다: ${JSON.stringify(imported)}`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

importSqlite()
  .then(() => pool.end())
  .catch(async (error) => {
    console.error('[import] 가져오기 실패:', error.message);
    await pool.end();
    process.exitCode = 1;
  });
