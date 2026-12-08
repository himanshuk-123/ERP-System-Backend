/**
 * Adds WhatsApp authorization & conversational draft session tables.
 */
exports.up = async function up(knex) {

  await knex.schema.createTable('whatsapp_users', (table) => {
    table.increments('id').primary();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    table.string('phone_e164', 20).notNullable();
    table.string('display_name', 120).nullable();
    table.string('role', 20).notNullable().defaultTo('OWNER');
    table.boolean('is_active').notNullable().defaultTo(true);
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.unique(['phone_e164']);
  });

  await knex.schema.createTable('whatsapp_sessions', (table) => {
    table.increments('id').primary();
    table.string('phone_e164', 20).notNullable();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    table.string('intent', 40).notNullable();
    table.text('draft_payload').notNullable();
    table.string('status', 20).notNullable().defaultTo('PENDING_CONFIRM');
    table.timestamp('expires_at').notNullable();
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.index(['phone_e164', 'status']);
  });
};

exports.down = async function down(knex) {

  await knex.schema.dropTableIfExists('whatsapp_sessions');
  await knex.schema.dropTableIfExists('whatsapp_users');
};
