const { getDb } = require('../config/db');

async function runSeeds() {
  const db = getDb();
  try {
    console.log('[Grocery Seed] Seeding sample data...');
    const [log] = await db.seed.run();
    console.log(`[Grocery Seed] Applied ${log.length} seed file(s).`);
  } finally {
    await db.destroy();
  }
}

runSeeds().catch((err) => {
  console.error('[Grocery Seed] Failed:', err.message);
  process.exit(1);
});
