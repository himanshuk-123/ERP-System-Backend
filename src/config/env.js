require('dotenv').config();

const DB_CLIENT = (process.env.DB_CLIENT || 'mssql').toLowerCase();
const SUPPORTED_CLIENTS = ['mssql', 'pg'];

if (!SUPPORTED_CLIENTS.includes(DB_CLIENT)) {
  throw new Error(
    `Unsupported DB_CLIENT="${DB_CLIENT}". Supported clients: ${SUPPORTED_CLIENTS.join(', ')}`
  );
}


const DEV_JWT_SECRET = 'grocery_erp_dev_secret_change_in_prod';
const DEV_WA_VERIFY_TOKEN = 'freshbasket_wa_verify_2026';
const NODE_ENV = process.env.NODE_ENV || 'development';

const env = {
  nodeEnv: NODE_ENV,
  isProduction: NODE_ENV === 'production',
  port: Number(process.env.PORT || 3001),
  jwtSecret: process.env.JWT_SECRET || DEV_JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  // Business dates (bill date, wastage date, expiry checks) are computed in this timezone, not UTC.
  appTimezone: process.env.APP_TIMEZONE || 'Asia/Kolkata',
  // Highest line discount (%) a CASHIER may give at the POS. Managers/owners may give up to 100%.
  cashierMaxDiscountPct: Number(process.env.CASHIER_MAX_DISCOUNT_PCT || 0),
  dbClient: DB_CLIENT,
  mssql: {
    host: process.env.MSSQL_HOST || 'localhost',
    port: Number(process.env.MSSQL_PORT || 1433),
    user: process.env.MSSQL_USER || 'sa',
    password: process.env.MSSQL_PASSWORD || '',
    database: process.env.MSSQL_DATABASE || 'grocery_erp',
    encrypt: process.env.MSSQL_ENCRYPT === 'true',
    trustServerCertificate: process.env.MSSQL_TRUST_SERVER_CERTIFICATE !== 'false',
    allowUnencrypted: process.env.MSSQL_ALLOW_UNENCRYPTED === 'true',
  },
  pg: {
    host: process.env.PG_HOST || 'localhost',
    port: Number(process.env.PG_PORT || 5432),
    user: process.env.PG_USER || 'postgres',
    password: process.env.PG_PASSWORD || '',
    database: process.env.PG_DATABASE || 'grocery_erp',
    ssl: process.env.PG_SSL === 'true',
  },
  whatsapp: {
    apiVersion: process.env.WA_API_VERSION || 'v21.0',
    phoneNumberId: process.env.WA_PHONE_NUMBER_ID || '',
    accessToken: process.env.WA_ACCESS_TOKEN || '',
    verifyToken: process.env.WA_VERIFY_TOKEN || DEV_WA_VERIFY_TOKEN,
    appSecret: process.env.WA_APP_SECRET || '',
    // Only for local development: accept webhook POSTs without a signature when WA_APP_SECRET is empty.
    allowUnsignedWebhooks:
      NODE_ENV !== 'production' && process.env.WA_ALLOW_UNSIGNED_WEBHOOKS === 'true',
    defaultStoreId: Number(process.env.WA_DEFAULT_STORE_ID || 1),
  },
};

function isLocalHost(host) {
  return ['localhost', '127.0.0.1', '::1'].includes(String(host || '').toLowerCase());
}

/**
 * Refuses to start a production server with unsafe settings. Returns the list of problems
 * (empty when the configuration is safe) so callers can log and exit.
 */
function validateProductionConfig(cfg = env) {
  if (!cfg.isProduction) return [];
  const problems = [];
  if (!process.env.JWT_SECRET || cfg.jwtSecret === DEV_JWT_SECRET || cfg.jwtSecret.length < 32) {
    problems.push('JWT_SECRET must be set to a random value of at least 32 characters.');
  }
  if (cfg.whatsapp.phoneNumberId || cfg.whatsapp.accessToken) {
    if (!cfg.whatsapp.appSecret) {
      problems.push('WA_APP_SECRET is required so WhatsApp webhook signatures can be verified.');
    }
    if (!process.env.WA_VERIFY_TOKEN || cfg.whatsapp.verifyToken === DEV_WA_VERIFY_TOKEN) {
      problems.push('WA_VERIFY_TOKEN must be set to your own secret value.');
    }
  }
  if (
    cfg.dbClient === 'mssql' &&
    !cfg.mssql.encrypt &&
    !isLocalHost(cfg.mssql.host) &&
    !cfg.mssql.allowUnencrypted
  ) {
    problems.push(
      'MSSQL_ENCRYPT=true is required for a remote SQL Server (set MSSQL_ALLOW_UNENCRYPTED=true only if the network is private).'
    );
  }
  if (cfg.dbClient === 'pg' && !cfg.pg.ssl && !isLocalHost(cfg.pg.host)) {
    problems.push('PG_SSL=true is required for a remote PostgreSQL server.');
  }
  return problems;
}

module.exports = env;
module.exports.validateProductionConfig = validateProductionConfig;
