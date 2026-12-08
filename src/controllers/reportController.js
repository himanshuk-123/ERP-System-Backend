const reportService = require('../services/reportService');
const { AppError } = require('../utils/errors');
const { parsePositiveInt } = require('../utils/validation');

function getStoreId(req) {
  if (!req.auth?.storeId) {
    throw new AppError('Authenticated store context missing', 401, 'UNAUTHORIZED');
  }
  return req.auth.storeId;
}

async function expiringLots(req, res) {
  const storeId = getStoreId(req);
  const days = req.query.days !== undefined ? parsePositiveInt(req.query.days, 'days') : 30;
  const data = await reportService.getExpiringLots({ storeId, days });
  res.json({ success: true, data });
}

async function lowStock(req, res) {
  const storeId = getStoreId(req);
  const data = await reportService.getLowStock(storeId);
  res.json({ success: true, data });
}

async function wastageLog(req, res) {
  const storeId = getStoreId(req);
  const data = await reportService.getWastageLog(storeId);
  res.json({ success: true, data });
}

async function trialBalance(req, res) {
  const storeId = getStoreId(req);
  const data = await reportService.getTrialBalance(storeId);
  res.json({ success: true, data });
}

module.exports = {
  expiringLots,
  lowStock,
  wastageLog,
  trialBalance,
};
