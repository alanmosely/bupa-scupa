// Internally use integer pence or cents. Only format at CSV, UI and JSON boundaries.
export function minorUnits(value) {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) return NaN;
  const amount = Number(match[2] + (match[3] || '').padEnd(2, '0'));
  if (!Number.isSafeInteger(amount)) return NaN;
  return match[1] ? -amount : amount;
}
export const parseMoney = (value) => minorUnits(String(value).replace(/[£€$,\s]/g, ''));
export function addUnits(total, value) {
  const sum = total + value;
  if (!Number.isSafeInteger(sum))
    throw new Error('Amount exceeds the supported range. Check the statement.');
  return sum;
}
export function fmtMoney(units) {
  if (!Number.isSafeInteger(units)) return '';
  const digits = String(Math.abs(units)).padStart(3, '0');
  return (units < 0 ? '-' : '') + digits.slice(0, -2) + '.' + digits.slice(-2).replace(/0$/, '');
}
