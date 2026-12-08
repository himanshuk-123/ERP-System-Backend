const posSaleService = require('../services/posSaleService');
const salesReturnService = require('../services/salesReturnService');
const purchaseService = require('../services/purchaseService');
const wastageService = require('../services/wastageService');
const { AppError } = require('../utils/errors');
const { parsePositiveInt } = require('../utils/validation');

function getStoreId(req) {
  if (!req.auth?.storeId) {
    throw new AppError('Authenticated store context missing', 401, 'UNAUTHORIZED');
  }
  return req.auth.storeId;
}

function actor(req) {
  return { storeId: getStoreId(req), role: req.auth.role, userId: req.auth.userId };
}

async function listPosSales(req, res) {
  const data = await posSaleService.listSales(getStoreId(req));
  res.json({ success: true, data });
}

async function getPosSale(req, res) {
  const id = parsePositiveInt(req.params.id, 'sale id');
  const data = await posSaleService.getSaleById(getStoreId(req), id);
  res.json({ success: true, data });
}

async function createPosSale(req, res) {
  // storeId / role / userId always come from the JWT, never from the body
  const data = await posSaleService.createSale({ ...req.body, ...actor(req) });
  res.status(201).json({ success: true, data });
}

async function createSaleReturn(req, res) {
  const saleId = parsePositiveInt(req.params.id, 'sale id');
  const data = await salesReturnService.createReturn({ ...req.body, ...actor(req), saleId });
  res.status(201).json({ success: true, data });
}

async function listSaleReturns(req, res) {
  const saleId = req.query.saleId ? parsePositiveInt(req.query.saleId, 'saleId') : null;
  const data = await salesReturnService.listReturns(getStoreId(req), saleId);
  res.json({ success: true, data });
}

async function listPurchases(req, res) {
  const data = await purchaseService.listPurchases(getStoreId(req));
  res.json({ success: true, data });
}

async function getPurchase(req, res) {
  const id = parsePositiveInt(req.params.id, 'purchase id');
  const data = await purchaseService.getPurchaseById(getStoreId(req), id);
  res.json({ success: true, data });
}

async function createPurchase(req, res) {
  const data = await purchaseService.createPurchase({ ...req.body, ...actor(req) });
  res.status(201).json({ success: true, data });
}

async function createPurchaseReturn(req, res) {
  const purchaseId = parsePositiveInt(req.params.id, 'purchase id');
  const data = await purchaseService.createReturn({ ...req.body, ...actor(req), purchaseId });
  res.status(201).json({ success: true, data });
}

async function listPurchaseReturns(req, res) {
  const purchaseId = req.query.purchaseId ? parsePositiveInt(req.query.purchaseId, 'purchaseId') : null;
  const data = await purchaseService.listReturns(getStoreId(req), purchaseId);
  res.json({ success: true, data });
}

async function listWastage(req, res) {
  const data = await wastageService.listWastage(getStoreId(req));
  res.json({ success: true, data });
}

async function recordWastage(req, res) {
  const data = await wastageService.recordWastage({ ...req.body, ...actor(req) });
  res.status(201).json({ success: true, data });
}

async function createStockAdjustment(req, res) {
  const data = await wastageService.adjustStock({ ...req.body, ...actor(req) });
  res.status(201).json({ success: true, data });
}

async function listStockAdjustments(req, res) {
  const data = await wastageService.listAdjustments(getStoreId(req));
  res.json({ success: true, data });
}

module.exports = {
  listPosSales,
  getPosSale,
  createPosSale,
  createSaleReturn,
  listSaleReturns,
  listPurchases,
  getPurchase,
  createPurchase,
  createPurchaseReturn,
  listPurchaseReturns,
  listWastage,
  recordWastage,
  createStockAdjustment,
  listStockAdjustments,
};
