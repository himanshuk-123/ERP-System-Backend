const Decimal = require('decimal.js');
const { AppError } = require('./errors');
const { toLocalYmd } = require('./dates');

function parsePositiveInt(value, fieldName) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new AppError(`${fieldName} must be a positive integer`, 400, 'VALIDATION_ERROR');
  }
  return num;
}

function parseNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError(`${fieldName} is required`, 400, 'VALIDATION_ERROR');
  }
  return value.trim();
}

function parseIsoDate(value, fieldName) {
  if (!value) {
    throw new AppError(`${fieldName} is required`, 400, 'VALIDATION_ERROR');
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new AppError(`${fieldName} must be a valid date (YYYY-MM-DD)`, 400, 'INVALID_DATE');
    }
    return toLocalYmd(value);
  }
  const str = String(value).trim();
  const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (ymdMatch) {
    const [, y, m, d] = ymdMatch;
    const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
    if (
      dt.getUTCFullYear() !== Number(y) ||
      dt.getUTCMonth() + 1 !== Number(m) ||
      dt.getUTCDate() !== Number(d)
    ) {
      throw new AppError(`${fieldName} is not a valid calendar date`, 400, 'INVALID_DATE');
    }
    return str;
  }
  const parsed = new Date(str);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError(`${fieldName} must be a valid date (YYYY-MM-DD)`, 400, 'INVALID_DATE');
  }
  return toLocalYmd(parsed);
}

function parseDecimal(value, fieldName, { min = null, max = null, gtZero = false } = {}) {
  if (value === undefined || value === null || value === '') {
    throw new AppError(`${fieldName} is required`, 400, 'VALIDATION_ERROR');
  }
  let dec;
  try {
    dec = new Decimal(value);
  } catch {
    throw new AppError(`${fieldName} must be a valid number`, 400, 'VALIDATION_ERROR');
  }
  if (!dec.isFinite()) {
    throw new AppError(`${fieldName} must be a finite number`, 400, 'VALIDATION_ERROR');
  }
  if (gtZero && dec.lte(0)) {
    throw new AppError(`${fieldName} must be greater than zero`, 400, 'VALIDATION_ERROR');
  }
  if (min !== null && dec.lt(min)) {
    throw new AppError(`${fieldName} cannot be less than ${min}`, 400, 'VALIDATION_ERROR');
  }
  if (max !== null && dec.gt(max)) {
    throw new AppError(`${fieldName} cannot exceed ${max}`, 400, 'VALIDATION_ERROR');
  }
  return dec;
}

module.exports = {
  parsePositiveInt,
  parseNonEmptyString,
  parseIsoDate,
  parseDecimal,
};
