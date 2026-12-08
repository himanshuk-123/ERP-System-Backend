const path = require('path');
const env = require('./src/config/env');

function buildKnexConfig(clientOverride) {
  const client = clientOverride || env.dbClient;
  const base = {
    migrations: {
      directory: path.join(__dirname, 'src', 'database', 'migrations'),
      tableName: 'knex_migrations',
    },
    seeds: {
      directory: path.join(__dirname, 'src', 'database', 'seeds'),
    },
    pool: { min: 2, max: 10 },
  };

  if (client === 'mssql') {
    return {
      ...base,
      client: 'mssql',
      connection: {
        server: env.mssql.host,
        port: env.mssql.port,
        user: env.mssql.user,
        password: env.mssql.password,
        database: env.mssql.database,
        options: {
          encrypt: env.mssql.encrypt,
          trustServerCertificate: env.mssql.trustServerCertificate,
        },
      },
    };
  }

  if (client === 'pg') {
    return {
      ...base,
      client: 'pg',
      connection: {
        host: env.pg.host,
        port: env.pg.port,
        user: env.pg.user,
        password: env.pg.password,
        database: env.pg.database,
        ssl: env.pg.ssl ? { rejectUnauthorized: false } : false,
      },
    };
  }

  throw new Error(`Unsupported Knex client: ${client}`);
}

module.exports = buildKnexConfig();
module.exports.buildKnexConfig = buildKnexConfig;
