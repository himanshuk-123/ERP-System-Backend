const { getDb } = require('../config/db');

async function runMigrations() {
  const db = getDb();
  try {
    const [batchNo, log] = await db.migrate.latest();
    console.log(
      `[Grocery Migrate] Batch ${batchNo} complete (${log.length} migration(s) applied)`
    );
  } finally {
    await db.destroy();
  }
}

runMigrations().catch((err) => {
  console.error('[Grocery Migrate] Failed:', err.message);
  process.exit(1);
});
