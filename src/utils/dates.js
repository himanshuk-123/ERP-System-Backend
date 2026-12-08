const env = require('../config/env');

/**
 * Formats a Date as YYYY-MM-DD in the store's business timezone (APP_TIMEZONE, default
 * Asia/Kolkata). Using toISOString() would give the UTC date, which is the previous day
 * for bills made between midnight and 05:30 IST.
 */
function toLocalYmd(date = new Date(), timeZone = env.appTimezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function todayLocal() {
  return toLocalYmd(new Date());
}

function addDaysYmd(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + Number(days)));
  return dt.toISOString().slice(0, 10);
}

/** Indian financial year label for a YYYY-MM-DD date, e.g. 2026-12-06 -> "2627". */
function financialYearCode(ymd) {
  const [y, m] = ymd.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${String(start % 100).padStart(2, '0')}${String((start + 1) % 100).padStart(2, '0')}`;
}

/**
 * Normalises a DATE column value to YYYY-MM-DD. The SQL Server driver returns DATE values as
 * UTC midnight, node-postgres as local midnight; a plain toISOString() would shift the
 * PostgreSQL value back one day on a server running in IST.
 */
function ymdFromDbDate(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const pad = (n) => String(n).padStart(2, '0');
    if (value.getUTCHours() === 0 && value.getUTCMinutes() === 0) {
      return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
    }
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  return String(value).slice(0, 10);
}

module.exports = { toLocalYmd, todayLocal, addDaysYmd, financialYearCode, ymdFromDbDate };
