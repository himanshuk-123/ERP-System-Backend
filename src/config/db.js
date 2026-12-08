const knex = require('knex');
const knexConfig = require('../../knexfile');
const env = require('./env');

let dbInstance = null;

function getDb() {
  if (!dbInstance) {
    dbInstance = knex(knexConfig);
  }
  return dbInstance;
}

function setDb(customKnex) {
  dbInstance = customKnex;
}

function getClientName(dbOrTrx = getDb()) {
  return (dbOrTrx.client && dbOrTrx.client.config && dbOrTrx.client.config.client) || 'mssql';
}

// Tables live in the database's default schema (dbo / public), referenced by plain name.
function table(dbOrTrx, tableName) {
  return dbOrTrx(tableName);
}

async function insertOne(dbOrTrx, tableName, data) {
  const rows = await table(dbOrTrx, tableName).insert(data).returning('*');
  if (Array.isArray(rows) && rows.length > 0) {
    if (typeof rows[0] === 'object') return rows[0];
    return table(dbOrTrx, tableName).where({ id: rows[0] }).first();
  }
  return null;
}

function whereCaseInsensitiveLike(queryBuilder, dbOrTrx, column, searchTerm) {
  const pattern = `%${String(searchTerm).trim()}%`;
  const client = getClientName(dbOrTrx);
  if (client === 'pg') {
    return queryBuilder.whereILike(column, pattern);
  }
  return queryBuilder.whereRaw(`LOWER(${column}) LIKE LOWER(?)`, [pattern]);
}

async function checkConnection(dbOrTrx = getDb()) {
  await dbOrTrx.raw('SELECT 1 AS ok');
  return { ok: true, client: getClientName(dbOrTrx) };
}

module.exports = {
  getDb,
  setDb,
  getClientName,
  table,
  insertOne,
  whereCaseInsensitiveLike,
  checkConnection,
};
