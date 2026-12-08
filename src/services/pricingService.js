const Decimal = require('decimal.js');
const { parseDecimal } = require('../utils/validation');

/**
 * Retail POS line. In India the MRP and shelf selling price already INCLUDE GST, so the
 * customer pays qty x price (less discount) and the GST is carved out of that amount.
 * The customer can therefore never be charged more than MRP.
 *
 * lineTotal = taxableValue + taxAmount exactly, so journals always balance.
 */
function calculatePosLine({ qty, mrp, unitPrice, discountPct = 0, gstRate = 0 }) {
  const q = parseDecimal(qty, 'qty', { gtZero: true });
  const m = parseDecimal(mrp ?? unitPrice, 'mrp', { min: 0 });
  const p = parseDecimal(unitPrice, 'unitPrice', { min: 0 });
  const discPct = parseDecimal(discountPct ?? 0, 'discountPct', { min: 0, max: 100 });
  const gst = parseDecimal(gstRate ?? 0, 'gstRate', { min: 0, max: 100 });

  const mrpTotal = new Decimal(q.mul(m).toFixed(4));
  const gross = new Decimal(q.mul(p).toFixed(4));
  const discountAmount = new Decimal(gross.mul(discPct).div(100).toFixed(4));
  const lineTotal = gross.minus(discountAmount);
  const taxableValue = new Decimal(lineTotal.mul(100).div(gst.plus(100)).toFixed(4));
  const taxAmount = lineTotal.minus(taxableValue);
  const mrpSavings = Decimal.max(0, mrpTotal.minus(lineTotal));

  return {
    mrpTotal: Number(mrpTotal.toFixed(4)),
    gross: Number(gross.toFixed(4)),
    discountAmount: Number(discountAmount.toFixed(4)),
    taxableValue: Number(taxableValue.toFixed(4)),
    taxAmount: Number(taxAmount.toFixed(4)),
    lineTotal: Number(lineTotal.toFixed(4)),
    mrpSavings: Number(mrpSavings.toFixed(4)),
  };
}

/**
 * Supplier purchase line. Supplier cost prices are quoted before GST, so GST is added on top.
 */
function calculatePurchaseLine({ qty, costPrice, gstRate = 0 }) {
  const q = parseDecimal(qty, 'qty', { gtZero: true });
  const c = parseDecimal(costPrice, 'costPrice', { min: 0 });
  const gst = parseDecimal(gstRate ?? 0, 'gstRate', { min: 0, max: 100 });

  const taxableValue = new Decimal(q.mul(c).toFixed(4));
  const taxAmount = new Decimal(taxableValue.mul(gst).div(100).toFixed(4));
  const lineTotal = taxableValue.plus(taxAmount);

  return {
    taxableValue: Number(taxableValue.toFixed(4)),
    taxAmount: Number(taxAmount.toFixed(4)),
    lineTotal: Number(lineTotal.toFixed(4)),
  };
}

module.exports = { calculatePosLine, calculatePurchaseLine };
