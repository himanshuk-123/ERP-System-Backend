/**
 * Grocery & Supermarket ERP + POS Schema (MS SQL Server & PostgreSQL compatible).
 * Tables are created in the database's default schema (dbo on SQL Server, public on PostgreSQL).
 */
exports.up = async function up(knex) {


  await knex.schema.createTable('stores', (table) => {
    table.increments('id').primary();
    table.string('name', 150).notNullable();
    table.string('gstin', 20).nullable();
    table.string('fssai_no', 40).nullable();
    table.string('phone', 30).nullable();
    table.string('address', 500).nullable();
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable('categories', (table) => {
    table.increments('id').primary();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    table.string('name', 100).notNullable();
    table.unique(['store_id', 'name']);
  });

  await knex.schema.createTable('products', (table) => {
    table.increments('id').primary();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    table.integer('category_id').unsigned().nullable().references('id').inTable('categories');
    table.string('sku', 64).notNullable();
    table.string('barcode', 64).nullable();
    table.string('name', 200).notNullable();
    table.string('brand', 120).nullable();
    table.string('hsn_code', 20).notNullable();
    table.decimal('gst_rate', 5, 2).notNullable().defaultTo(5.0);
    // KG, LITER, PCS, PACK
    table.string('unit_type', 20).notNullable().defaultTo('PCS');
    table.boolean('allow_decimal_qty').notNullable().defaultTo(false);
    table.decimal('mrp', 18, 4).notNullable();
    table.decimal('selling_price', 18, 4).notNullable();
    table.decimal('cost_price', 18, 4).notNullable().defaultTo(0);
    table.decimal('stock_qty', 18, 4).notNullable().defaultTo(0);
    table.decimal('reorder_level', 18, 4).notNullable().defaultTo(10);
    table.boolean('is_perishable').notNullable().defaultTo(false);
    table.boolean('is_active').notNullable().defaultTo(true);
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.unique(['store_id', 'sku']);
    table.index(['store_id', 'barcode']);
    table.index(['store_id', 'name']);
  });

  await knex.schema.createTable('product_lots', (table) => {
    table.increments('id').primary();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    table.integer('product_id').unsigned().notNullable().references('id').inTable('products');
    table.string('lot_code', 64).notNullable();
    table.date('expiry_date').nullable();
    table.decimal('cost_price', 18, 4).notNullable();
    table.decimal('qty_available', 18, 4).notNullable().defaultTo(0);
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.unique(['store_id', 'product_id', 'lot_code']);
    table.index(['store_id', 'expiry_date']);
  });

  await knex.schema.createTable('parties', (table) => {
    table.increments('id').primary();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    // CUSTOMER, SUPPLIER, BOTH
    table.string('type', 20).notNullable();
    table.string('name', 200).notNullable();
    table.string('phone', 30).nullable();
    table.string('gstin', 20).nullable();
    table.string('address', 500).nullable();
    table.integer('loyalty_points').notNullable().defaultTo(0);
    table.decimal('credit_limit', 18, 4).notNullable().defaultTo(0);
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.index(['store_id', 'type']);
  });

  await knex.schema.createTable('purchases', (table) => {
    table.increments('id').primary();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    table.integer('supplier_id').unsigned().notNullable().references('id').inTable('parties');
    table.string('supplier_bill_no', 64).notNullable();
    table.date('purchase_date').notNullable();
    table.decimal('subtotal', 18, 4).notNullable();
    table.decimal('tax_total', 18, 4).notNullable();
    table.decimal('grand_total', 18, 4).notNullable();
    table.string('status', 20).notNullable().defaultTo('POSTED');
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.unique(['store_id', 'supplier_id', 'supplier_bill_no']);
  });

  await knex.schema.createTable('purchase_items', (table) => {
    table.increments('id').primary();
    table.integer('purchase_id').unsigned().notNullable().references('id').inTable('purchases');
    table.integer('product_id').unsigned().notNullable().references('id').inTable('products');
    table.integer('lot_id').unsigned().nullable().references('id').inTable('product_lots');
    table.decimal('qty', 18, 4).notNullable();
    table.decimal('cost_price', 18, 4).notNullable();
    table.decimal('gst_rate', 5, 2).notNullable();
    table.decimal('tax_amount', 18, 4).notNullable();
    table.decimal('line_total', 18, 4).notNullable();
  });

  await knex.schema.createTable('pos_sales', (table) => {
    table.increments('id').primary();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    table.integer('customer_id').unsigned().nullable().references('id').inTable('parties');
    table.string('bill_no', 64).notNullable();
    table.date('bill_date').notNullable();
    table.decimal('mrp_total', 18, 4).notNullable().defaultTo(0);
    table.decimal('subtotal', 18, 4).notNullable();
    table.decimal('discount_total', 18, 4).notNullable().defaultTo(0);
    table.decimal('tax_total', 18, 4).notNullable();
    table.decimal('grand_total', 18, 4).notNullable();
    table.decimal('total_savings', 18, 4).notNullable().defaultTo(0);
    table.string('payment_mode', 30).notNullable().defaultTo('CASH');
    table.integer('loyalty_points_earned').notNullable().defaultTo(0);
    table.string('status', 20).notNullable().defaultTo('POSTED');
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.unique(['store_id', 'bill_no']);
  });

  await knex.schema.createTable('pos_sale_items', (table) => {
    table.increments('id').primary();
    table.integer('pos_sale_id').unsigned().notNullable().references('id').inTable('pos_sales');
    table.integer('product_id').unsigned().notNullable().references('id').inTable('products');
    table.decimal('qty', 18, 4).notNullable();
    table.decimal('mrp', 18, 4).notNullable();
    table.decimal('unit_price', 18, 4).notNullable();
    table.decimal('discount_pct', 5, 2).notNullable().defaultTo(0);
    table.decimal('gst_rate', 5, 2).notNullable();
    table.decimal('tax_amount', 18, 4).notNullable();
    table.decimal('line_total', 18, 4).notNullable();
  });

  await knex.schema.createTable('stock_movements', (table) => {
    table.increments('id').primary();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    table.integer('product_id').unsigned().notNullable().references('id').inTable('products');
    table.integer('lot_id').unsigned().nullable().references('id').inTable('product_lots');
    // OPENING, PURCHASE_IN, POS_SALE_OUT, WASTAGE_OUT, ADJUSTMENT
    table.string('movement_type', 30).notNullable();
    table.string('reference_type', 30).notNullable();
    table.integer('reference_id').unsigned().notNullable();
    table.decimal('qty_delta', 18, 4).notNullable();
    table.decimal('balance_after', 18, 4).notNullable();
    table.string('notes', 250).nullable();
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.index(['store_id', 'product_id']);
  });

  await knex.schema.createTable('accounts', (table) => {
    table.increments('id').primary();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    table.string('code', 32).notNullable();
    table.string('name', 120).notNullable();
    table.string('account_type', 20).notNullable();
    table.unique(['store_id', 'code']);
  });

  await knex.schema.createTable('journal_entries', (table) => {
    table.increments('id').primary();
    table.integer('store_id').unsigned().notNullable().references('id').inTable('stores');
    table.date('entry_date').notNullable();
    table.string('reference_type', 30).notNullable();
    table.integer('reference_id').unsigned().notNullable();
    table.string('narration', 300).nullable();
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable('journal_lines', (table) => {
    table.increments('id').primary();
    table
      .integer('journal_entry_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('journal_entries');
    table.integer('account_id').unsigned().notNullable().references('id').inTable('accounts');
    table.decimal('debit', 18, 4).notNullable().defaultTo(0);
    table.decimal('credit', 18, 4).notNullable().defaultTo(0);
  });
};

exports.down = async function down(knex) {

  await knex.schema.dropTableIfExists('journal_lines');
  await knex.schema.dropTableIfExists('journal_entries');
  await knex.schema.dropTableIfExists('accounts');
  await knex.schema.dropTableIfExists('stock_movements');
  await knex.schema.dropTableIfExists('pos_sale_items');
  await knex.schema.dropTableIfExists('pos_sales');
  await knex.schema.dropTableIfExists('purchase_items');
  await knex.schema.dropTableIfExists('purchases');
  await knex.schema.dropTableIfExists('parties');
  await knex.schema.dropTableIfExists('product_lots');
  await knex.schema.dropTableIfExists('products');
  await knex.schema.dropTableIfExists('categories');
  await knex.schema.dropTableIfExists('stores');
};
