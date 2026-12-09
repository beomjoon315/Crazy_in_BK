const TABLES = ['users', 'letters', 'admin_settings', 'sessions', 'admin_sessions'];

function createPersistence({ db }) {
  async function counts() {
    const [users, letters, admin] = await Promise.all([
      db.prepare('SELECT COUNT(*) AS c FROM users').get(),
      db.prepare('SELECT COUNT(*) AS c FROM letters').get(),
      db.prepare("SELECT COUNT(*) AS c FROM admin_settings WHERE key = 'pw_hash'").get(),
    ]);
    return {
      users: Number(users.c),
      letters: Number(letters.c),
      admin: Number(admin.c),
    };
  }

  async function exportPayload() {
    const [users, letters, admin_settings, sessions, admin_sessions, rowCounts] = await Promise.all([
      ...TABLES.map((table) => db.prepare(`SELECT * FROM ${table}`).all()),
      counts(),
    ]);
    return {
      savedAt: new Date().toISOString(),
      users,
      letters,
      admin_settings,
      sessions,
      admin_sessions,
      counts: rowCounts,
    };
  }

  async function status() {
    const rowCounts = await counts();
    return { savedAt: null, ...rowCounts, snapshots: 0 };
  }

  return { counts, exportPayload, status };
}

module.exports = { createPersistence };
