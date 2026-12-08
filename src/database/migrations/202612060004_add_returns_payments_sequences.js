const NEW_ACCOUNTS = [
  { code: '1110', name: 'Bank / UPI & Card Settlements', account_type: 'ASSET' },
  { code: '3100', name: 'Opening Balance Equity', account_type: 'EQUITY' },
  { code: '5300', name: 'Inventory Count Adjustments', account_type: 'EXPENSE' },
];
const DOCUMENT_TYPES = ['POS_SALE', 'SALES_RETURN', 'PURCHASE_RETURN', 'RECEIPT', 'PAYMENT', 'ADJUSTMENT'];

/**
 * Pre-launch fixes:
 * - server-side document numbering (document_sequences)
 * - lot consumption per sale line (so returns restore the right lots and COGS uses lot cost)
 * - sales returns, purchase returns, stock count adjustments
 * - customer receipts / supplier payments with running party balances
 * - WhatsApp inbound message de-duplication
 * - Bank/UPI, Opening Balance Equity and Inventory Adjustment accounts for existing stores
 */
exports.up = async function up(knex) {
  const t = (tbl) => knex.from(tbl);

  await knex.schema.alterTable('parties', (table) => {
    table.decimal('receivable_balance', 18, 4).notNullable().defaultTo(0);
    table.decimal('payable_balance', 18, 4).notNullable().defaultTo(0);
  });

  await knex.schema.alterTable('pos_sales', (table) => {
    table.integer('created_by').unsigned().nullable();
    table.decimal('refunded_total', 18, 4).notNullable().defaultTo(0);
  });

  await knex.schema.alterTable('pos_sale_items', (table) => {
    table.decimal('returned_qty', 18, 4).notNullable().defaultTo(0);
    table.decimal('cost_amount', 18, 4).notNullable().defaultTo(0);
  });

  await knex.schema.alterTable('purchases', (table) => {
    table.integer('created_by').unsigned().nullable();
  });

  await knex.schema.alterTable('purchase_items', (table) => {
    table.decimal('returned_qty', 18, 4).notNullable().defaultTo(0);
  });

  await knex.schema.createTable('document_sequences', (table) => {
    table.increments('id').primary();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    table.string('doc_type', 30).notNullable();
    table.string('fy_code', 10).notNullable().defaultTo('');
    table.integer('last_no').notNullable().defaultTo(0);
    table.unique(['store_id', 'doc_type']);
  });

  await knex.schema.createTable('pos_sale_item_lots', (table) => {
    table.increments('id').primary();
    table
      .integer('pos_sale_item_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('pos_sale_items');
    // NULL = stock that was not tracked in any lot (legacy opening stock)
    table.integer('lot_id').unsigned().nullable().references('id').inTable('product_lots');
    table.decimal('qty', 18, 4).notNullable();
    table.decimal('cost_price', 18, 4).notNullable();
    table.decimal('returned_qty', 18, 4).notNullable().defaultTo(0);
    table.index(['pos_sale_item_id']);
  });

  await knex.schema.createTable('sales_returns', (table) => {
    table.increments('id').primary();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    table.integer('pos_sale_id').unsigned().notNullable().references('id').inTable('pos_sales');
    table.string('return_no', 64).notNullable();
    table.date('return_date').notNullable();
    table.string('refund_mode', 30).notNullable();
    table.boolean('restocked').notNullable().defaultTo(true);
    table.decimal('tax_total', 18, 4).notNullable();
    table.decimal('grand_total', 18, 4).notNullable();
    table.decimal('cost_total', 18, 4).notNullable().defaultTo(0);
    table.string('reason', 250).nullable();
    table.integer('created_by').unsigned().nullable();
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.unique(['store_id', 'return_no']);
  });

  await knex.schema.createTable('sales_return_items', (table) => {
    table.increments('id').primary();
    table
      .integer('sales_return_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('sales_returns');
    table
      .integer('pos_sale_item_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('pos_sale_items');
    table.integer('product_id').unsigned().notNullable().references('id').inTable('products');
    table.decimal('qty', 18, 4).notNullable();
    table.decimal('tax_amount', 18, 4).notNullable();
    table.decimal('line_total', 18, 4).notNullable();
    table.decimal('cost_amount', 18, 4).notNullable().defaultTo(0);
  });

  await knex.schema.createTable('purchase_returns', (table) => {
    table.increments('id').primary();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    table.integer('purchase_id').unsigned().notNullable().references('id').inTable('purchases');
    table.string('return_no', 64).notNullable();
    table.date('return_date').notNullable();
    table.decimal('tax_total', 18, 4).notNullable();
    table.decimal('grand_total', 18, 4).notNullable();
    table.string('reason', 250).nullable();
    table.integer('created_by').unsigned().nullable();
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.unique(['store_id', 'return_no']);
  });

  await knex.schema.createTable('purchase_return_items', (table) => {
    table.increments('id').primary();
    table
      .integer('purchase_return_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('purchase_returns');
    table
      .integer('purchase_item_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('purchase_items');
    table.integer('product_id').unsigned().notNullable().references('id').inTable('products');
    table.decimal('qty', 18, 4).notNullable();
    table.decimal('tax_amount', 18, 4).notNullable();
    table.decimal('line_total', 18, 4).notNullable();
  });

  await knex.schema.createTable('payments', (table) => {
    table.increments('id').primary();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    table.integer('party_id').unsigned().notNullable().references('id').inTable('parties');
    // IN = customer pays the store, OUT = store pays a supplier
    table.string('direction', 5).notNullable();
    table.string('doc_no', 64).notNullable();
    table.date('payment_date').notNullable();
    table.decimal('amount', 18, 4).notNullable();
    table.string('mode', 20).notNullable();
    table.string('reference', 120).nullable();
    table.string('notes', 250).nullable();
    table.integer('created_by').unsigned().nullable();
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.unique(['store_id', 'doc_no']);
    table.index(['store_id', 'party_id']);
  });

  await knex.schema.createTable('stock_adjustments', (table) => {
    table.increments('id').primary();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    table.integer('product_id').unsigned().notNullable().references('id').inTable('products');
    table.string('doc_no', 64).notNullable();
    table.date('adjustment_date').notNullable();
    table.decimal('system_qty', 18, 4).notNullable();
    table.decimal('counted_qty', 18, 4).notNullable();
    table.decimal('diff_qty', 18, 4).notNullable();
    table.decimal('value', 18, 4).notNullable();
    table.string('reason', 250).notNullable();
    table.integer('created_by').unsigned().nullable();
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.unique(['store_id', 'doc_no']);
  });

  await knex.schema.createTable('whatsapp_inbound_messages', (table) => {
    table.increments('id').primary();
    table.string('wa_message_id', 128).notNullable();
    table.string('phone_e164', 20).nullable();
    table.timestamp('received_at').notNullable().defaultTo(knex.fn.now());
    table.unique(['wa_message_id']);
  });

  // ---- Data for stores that already exist ----
  const stores = await t('stores').select('id');
  for (const store of stores) {
    const existingCodes = (await t('accounts').where({ store_id: store.id }).select('code')).map(
      (r) => r.code
    );
    const missing = NEW_ACCOUNTS.filter((a) => !existingCodes.includes(a.code));
    if (missing.length) {
      await t('accounts').insert(missing.map((a) => ({ store_id: store.id, ...a })));
    }

    await t('document_sequences').insert(
      DOCUMENT_TYPES.map((docType) => ({ store_id: store.id, doc_type: docType, fy_code: '', last_no: 0 }))
    );
  }

  // Opening party balances from existing documents
  const creditSales = await t('pos_sales')
    .where({ payment_mode: 'CREDIT' })
    .whereNotNull('customer_id')
    .groupBy('customer_id')
    .select('customer_id')
    .sum({ total: 'grand_total' });
  for (const row of creditSales) {
    await t('parties')
      .where({ id: row.customer_id })
      .update({ receivable_balance: Number(row.total || 0) });
  }

  const purchases = await t('purchases')
    .groupBy('supplier_id')
    .select('supplier_id')
    .sum({ total: 'grand_total' });
  for (const row of purchases) {
    await t('parties')
      .where({ id: row.supplier_id })
      .update({ payable_balance: Number(row.total || 0) });
  }

  // Sale line cost for existing bills (best available figure: product cost at migration time)
  const items = await t('pos_sale_items as psi')
    .join('products as p', 'p.id', 'psi.product_id')
    .select('psi.id', 'psi.qty', 'p.cost_price');
  for (const it of items) {
    await t('pos_sale_items')
      .where({ id: it.id })
      .update({ cost_amount: Number((Number(it.qty) * Number(it.cost_price)).toFixed(4)) });
  }
};

exports.down = async function down(knex) {

  await knex.schema.dropTableIfExists('whatsapp_inbound_messages');
  await knex.schema.dropTableIfExists('stock_adjustments');
  await knex.schema.dropTableIfExists('payments');
  await knex.schema.dropTableIfExists('purchase_return_items');
  await knex.schema.dropTableIfExists('purchase_returns');
  await knex.schema.dropTableIfExists('sales_return_items');
  await knex.schema.dropTableIfExists('sales_returns');
  await knex.schema.dropTableIfExists('pos_sale_item_lots');
  await knex.schema.dropTableIfExists('document_sequences');

  await knex.schema.alterTable('purchase_items', (table) => table.dropColumn('returned_qty'));
  await knex.schema.alterTable('purchases', (table) => table.dropColumn('created_by'));
  await knex.schema.alterTable('pos_sale_items', (table) => {
    table.dropColumn('returned_qty');
    table.dropColumn('cost_amount');
  });
  await knex.schema.alterTable('pos_sales', (table) => {
    table.dropColumn('created_by');
    table.dropColumn('refunded_total');
  });
  await knex.schema.alterTable('parties', (table) => {
    table.dropColumn('receivable_balance');
    table.dropColumn('payable_balance');
  });
};
