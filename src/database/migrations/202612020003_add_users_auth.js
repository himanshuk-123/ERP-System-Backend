/**
 * Adds multi-tenant user authentication table (users) scoped to stores.
 */
exports.up = async function up(knex) {

  await knex.schema.createTable('users', (table) => {
    table.increments('id').primary();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    table.string('name', 120).notNullable();
    table.string('email', 150).notNullable();
    table.string('phone', 30).nullable();
    table.string('password_hash', 255).notNullable();
    table.string('role', 20).notNullable().defaultTo('OWNER');
    table.boolean('is_active').notNullable().defaultTo(true);
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.unique(['email']);
    table.index(['store_id', 'role']);
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists('users');
};
