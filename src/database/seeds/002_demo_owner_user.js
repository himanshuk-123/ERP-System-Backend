const bcrypt = require('bcryptjs');
const { insertOne, table } = require('../../config/db');

exports.seed = async function seed(knex) {
  const store = await table(knex, 'stores').orderBy('id', 'asc').first();
  if (!store) return;

  const existingUser = await table(knex, 'users')
    .where({ email: 'owner@freshbasket.local' })
    .first();
  if (existingUser) return;

  const passwordHash = await bcrypt.hash('Fresh@123', 10);
  await insertOne(knex, 'users', {
    store_id: store.id,
    name: 'FreshBasket Demo Owner',
    email: 'owner@freshbasket.local',
    phone: store.phone || '+91-9820099887',
    password_hash: passwordHash,
    role: 'OWNER',
    is_active: true,
  });
};
