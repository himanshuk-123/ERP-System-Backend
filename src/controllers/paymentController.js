const paymentService = require('../services/paymentService');

function actor(req) {
  return { storeId: req.auth.storeId, role: req.auth.role, userId: req.auth.userId };
}

async function listPayments(req, res) {
  const data = await paymentService.listPayments(req.auth.storeId, { partyId: req.query.partyId });
  res.json({ success: true, data });
}

async function recordCustomerReceipt(req, res) {
  const data = await paymentService.recordCustomerReceipt({
    ...req.body,
    ...actor(req),
    partyId: req.body?.customerId,
  });
  res.status(201).json({ success: true, data });
}

async function recordSupplierPayment(req, res) {
  const data = await paymentService.recordSupplierPayment({
    ...req.body,
    ...actor(req),
    partyId: req.body?.supplierId,
  });
  res.status(201).json({ success: true, data });
}

module.exports = { listPayments, recordCustomerReceipt, recordSupplierPayment };
