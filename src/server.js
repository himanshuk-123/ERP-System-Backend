const env = require('./config/env');
const { getDb, checkConnection } = require('./config/db');
const { createApp } = require('./app');

async function startServer() {
  const problems = env.validateProductionConfig();
  if (problems.length > 0) {
    console.error('[GroceryERP] Refusing to start with unsafe production configuration:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }

  try {
    const dbStatus = await checkConnection();
    console.log(`[Grocery DB] Connected using "${dbStatus.client}"`);
  } catch (err) {
    if (env.isProduction) {
      console.error(`[Grocery DB] Cannot connect to database: ${err.message}`);
      process.exit(1);
    }
    console.warn(`[Grocery DB] Warning: ${err.message}`);
  }

  const app = createApp();
  const server = app.listen(env.port, () => {
    console.log(`[GroceryERP] Server listening on http://localhost:${env.port}`);
  });

  const shutdown = async () => {
    server.close(async () => {
      await getDb().destroy();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('unhandledRejection', (reason) => {
    console.error('[GroceryERP] Unhandled promise rejection:', reason);
  });
}

startServer();
