const productRepo = require('../repositories/productRepository');
const productService = require('../services/productService');
const partyRepo = require('../repositories/partyRepository');
const { AppError } = require('../utils/errors');
const { parsePositiveInt, parseNonEmptyString, parseDecimal } = require('../utils/validation');

const ALLOWED_UNITS = ['KG', 'GRAM', 'LITER', 'ML', 'PCS', 'PACK'];
const ALLOWED_PARTY_TYPES = ['CUSTOMER', 'SUPPLIER', 'BOTH'];

function getStoreId(req) {
  if (!req.auth?.storeId) {
    throw new AppError('Authenticated store context missing', 401, 'UNAUTHORIZED');
  }
  return req.auth.storeId;
}

async function listCategories(req, res) {
  const storeId = getStoreId(req);
  const data = await productRepo.listCategories(storeId);
  res.json({ success: true, data });
}

async function createCategory(req, res) {
  const storeId = getStoreId(req);
  const name = parseNonEmptyString(req.body?.name, 'name');
  const data = await productRepo.createCategory({ store_id: storeId, name });
  res.status(201).json({ success: true, data });
}

async function listProducts(req, res) {
  const storeId = getStoreId(req);
  const data = await productRepo.list({
    storeId,
    search: req.query.search,
    categoryId: req.query.categoryId ? parsePositiveInt(req.query.categoryId, 'categoryId') : undefined,
  });
  res.json({ success: true, data });
}

async function getByBarcode(req, res) {
  const storeId = getStoreId(req);
  const barcode = parseNonEmptyString(req.params.barcode, 'barcode');
  const product = await productRepo.findByBarcode(storeId, barcode);
  if (!product) throw new AppError(`No item found for barcode "${barcode}"`, 404, 'NOT_FOUND');
  res.json({ success: true, data: product });
}

/**
 * Validates the editable product fields shared by create and update.
 * Stock is never set here: it changes only through purchases, sales, wastage and stock counts.
 */
function parseProductFields(body = {}) {
  const {
    categoryId,
    sku,
    barcode,
    name,
    brand,
    hsnCode,
    gstRate = 5,
    unitType = 'PCS',
    allowDecimalQty,
    mrp,
    sellingPrice,
    costPrice = 0,
    reorderLevel = 10,
    isPerishable = false,
  } = body;

  const cleanSku = parseNonEmptyString(sku, 'sku');
  const cleanName = parseNonEmptyString(name, 'name');
  const cleanHsn = parseNonEmptyString(hsnCode, 'hsnCode');
  const cleanUnit = String(unitType || 'PCS').trim().toUpperCase();
  if (!ALLOWED_UNITS.includes(cleanUnit)) {
    throw new AppError(`Invalid unitType. Allowed: ${ALLOWED_UNITS.join(', ')}`, 400, 'VALIDATION_ERROR');
  }

  const validMrp = parseDecimal(mrp, 'mrp', { min: 0 });
  const validSell = parseDecimal(sellingPrice ?? mrp, 'sellingPrice', { min: 0 });
  const validCost = parseDecimal(costPrice ?? 0, 'costPrice', { min: 0 });
  const validReorder = parseDecimal(reorderLevel ?? 10, 'reorderLevel', { min: 0 });
  const validGst = parseDecimal(gstRate ?? 5, 'gstRate', { min: 0, max: 100 });

  const defaultDecimal = ['KG', 'GRAM', 'LITER', 'ML'].includes(cleanUnit);
  const resolvedAllowDecimal = allowDecimalQty !== undefined ? Boolean(allowDecimalQty) : defaultDecimal;
  if (validMrp.gt(0) && validSell.gt(validMrp)) {
    throw new AppError('Selling price cannot be more than MRP', 400, 'VALIDATION_ERROR');
  }

  return {
    category_id: categoryId ? parsePositiveInt(categoryId, 'categoryId') : null,
    sku: cleanSku,
    barcode: barcode ? String(barcode).trim() : null,
    name: cleanName,
    brand: brand ? String(brand).trim() : null,
    hsn_code: cleanHsn,
    gst_rate: Number(validGst.toFixed(2)),
    unit_type: cleanUnit,
    allow_decimal_qty: resolvedAllowDecimal,
    mrp: Number(validMrp.toFixed(4)),
    selling_price: Number(validSell.toFixed(4)),
    cost_price: Number(validCost.toFixed(4)),
    reorder_level: Number(validReorder.toFixed(4)),
    is_perishable: Boolean(isPerishable),
  };
}

async function createProduct(req, res) {
  const storeId = getStoreId(req);
  const fields = parseProductFields(req.body);
  const validStock = parseDecimal(req.body?.stockQty ?? 0, 'stockQty', { min: 0 });
  if (!fields.allow_decimal_qty && !validStock.isInteger()) {
    throw new AppError(
      `Opening stock for "${fields.name}" (${fields.unit_type}) must be a whole number when decimal quantities are disabled`,
      400,
      'FRACTIONAL_QTY_NOT_ALLOWED'
    );
  }

  const data = await productService.createProduct(
    { store_id: storeId, ...fields, stock_qty: Number(validStock.toFixed(4)) },
    { openingLotCode: req.body?.openingLotCode, openingExpiryDate: req.body?.openingExpiryDate }
  );

  res.status(201).json({ success: true, data });
}

async function updateProduct(req, res) {
  const storeId = getStoreId(req);
  const productId = parsePositiveInt(req.params.id, 'id');
  const data = await productService.updateProduct(storeId, productId, parseProductFields(req.body));
  res.json({ success: true, data });
}

async function listParties(req, res) {
  const storeId = getStoreId(req);
  const data = await partyRepo.list({
    storeId,
    type: req.query.type,
    search: req.query.search,
  });
  res.json({ success: true, data });
}

async function createParty(req, res) {
  const storeId = getStoreId(req);
  const { type, name, phone, gstin, address, creditLimit = 0 } = req.body;
  const cleanType = parseNonEmptyString(type, 'type').toUpperCase();
  if (!ALLOWED_PARTY_TYPES.includes(cleanType)) {
    throw new AppError(`Invalid party type. Allowed: ${ALLOWED_PARTY_TYPES.join(', ')}`, 400, 'VALIDATION_ERROR');
  }
  const cleanName = parseNonEmptyString(name, 'name');
  const validLimit = parseDecimal(creditLimit ?? 0, 'creditLimit', { min: 0 });

  const data = await partyRepo.create({
    store_id: storeId,
    type: cleanType,
    name: cleanName,
    phone: phone ? String(phone).trim() : null,
    gstin: gstin ? String(gstin).trim() : null,
    address: address ? String(address).trim() : null,
    credit_limit: Number(validLimit.toFixed(4)),
  });

  res.status(201).json({ success: true, data });
}

module.exports = {
  listCategories,
  createCategory,
  listProducts,
  getByBarcode,
  createProduct,
  updateProduct,
  listParties,
  createParty,
};
