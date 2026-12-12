import { minorUnits, addUnits } from './money.js';
import { CLAIM_STATUS } from './model.js';
import { ScupaError } from './errors.js';

/** @typedef {{notes: string, chasedOn: string, followUpOn: string, pinned: boolean, reviewed: boolean, assessmentKey?: string}} FollowUp */
/** @typedef {{focus?:string, search?: string, member?: string, status?: string, provider?: string, receivedMonth?: string, from?: string, to?: string, dateField?: string, sort?: string, direction?: string, view?: string}} ClaimQuery */
export const DATE_FIELDS = ['received_date', 'treatment_date', 'payment_date'];
export const SORT_FIELDS = [...DATE_FIELDS, 'member', 'provider', 'claimed', 'paid', 'status'];
const statuses = {
  awaiting: CLAIM_STATUS.awaiting,
  partial: CLAIM_STATUS.partial,
  rejected: CLAIM_STATUS.rejected,
  paid: CLAIM_STATUS.paid,
  duplicate: CLAIM_STATUS.duplicate,
  planRate: CLAIM_STATUS.planRate,
};
export const emptyFollowUp = () => ({
  notes: '',
  chasedOn: '',
  followUpOn: '',
  pinned: false,
  reviewed: false,
});
export function validDate(value) {
  return (
    typeof value === 'string' &&
    (value === '' ||
      (/^\d{4}-\d{2}-\d{2}$/.test(value) &&
        Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString().slice(0, 10) === value))
  );
}
export function localToday() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
/** @param {ClaimQuery} query */
export function validateQuery(query = {}) {
  const text = [
    'focus',
    'search',
    'member',
    'status',
    'provider',
    'receivedMonth',
    'from',
    'to',
    'dateField',
    'sort',
    'direction',
    'view',
  ];
  if (
    !query ||
    typeof query !== 'object' ||
    Array.isArray(query) ||
    Object.entries(query).some(
      ([key, value]) => !text.includes(key) || typeof value !== 'string' || value.length > 500,
    ) ||
    (query.receivedMonth && !validDate(query.receivedMonth + '-01')) ||
    !validDate(query.from || '') ||
    !validDate(query.to || '') ||
    (query.from && query.to && query.from > query.to) ||
    (query.status && !Object.hasOwn(statuses, query.status)) ||
    (query.dateField && !DATE_FIELDS.includes(query.dateField)) ||
    (query.sort && !SORT_FIELDS.includes(query.sort)) ||
    (query.direction && !['asc', 'desc'].includes(query.direction)) ||
    (query.focus && !Object.hasOwn(focusLabels, query.focus)) ||
    (query.view && !['all', 'attention'].includes(query.view))
  )
    throw new ScupaError(
      'INVALID_INPUT',
      'Choose valid claim filters and a date range with the start before the end.',
    );
  return query;
}
/** @param {FollowUp} followUp */
export function validateFollowUp(followUp) {
  if (
    !followUp ||
    typeof followUp !== 'object' ||
    Array.isArray(followUp) ||
    Object.keys(followUp)
      .filter((key) => key !== 'assessmentKey')
      .sort()
      .join(',') !== 'chasedOn,followUpOn,notes,pinned,reviewed' ||
    (followUp.assessmentKey !== undefined &&
      (typeof followUp.assessmentKey !== 'string' || followUp.assessmentKey.length > 1000000)) ||
    typeof followUp.notes !== 'string' ||
    followUp.notes.length > 4000 ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(followUp.notes) ||
    !validDate(followUp.chasedOn) ||
    !validDate(followUp.followUpOn) ||
    typeof followUp.pinned !== 'boolean' ||
    typeof followUp.reviewed !== 'boolean'
  )
    throw new ScupaError(
      'INVALID_INPUT',
      'Enter valid follow-up dates and notes up to 4,000 characters.',
    );
  return followUp;
}
/** @param {import('./model.js').ClaimRow} row */
export const assessmentKey = (row) =>
  JSON.stringify(
    ['status', 'claimed', 'paid', 'currency', 'paid_currency', 'payment_date', 'notes'].map(
      (field) => row[field] || '',
    ),
  );
export const assessmentReviewed = (row, followUp) =>
  followUp.reviewed && followUp.assessmentKey === assessmentKey(row);
/** @param {import('./model.js').ClaimRow} row @param {FollowUp} followUp */
export function attentionReasons(
  row,
  followUp = emptyFollowUp(),
  today = localToday(),
  importPending = false,
) {
  const reasons = [];
  if (importPending) reasons.push('Statement needs attention');
  if (followUp.followUpOn)
    reasons.push(followUp.followUpOn <= today ? 'Follow-up due' : 'Follow-up scheduled');
  if (followUp.pinned) reasons.push('Pinned');
  if (!assessmentReviewed(row, followUp)) {
    if (row.status === CLAIM_STATUS.awaiting) {
      const age =
        validDate(row.received_date) && row.received_date
          ? Math.max(0, Math.floor((Date.parse(today) - Date.parse(row.received_date)) / 86400000))
          : null;
      reasons.push(
        age === null
          ? 'Awaiting statement'
          : `Awaiting statement · ${age} ${age === 1 ? 'day' : 'days'}`,
      );
    } else if (row.status === CLAIM_STATUS.rejected) reasons.push('Rejected · review assessment');
    else if (row.status === CLAIM_STATUS.partial) reasons.push('Partially paid · review invoice');
  }
  return reasons;
}
export const focusLabels = {
  due: 'Follow-up due',
  ageing: 'Awaiting 30 days or more',
  difference: 'Possible shortfall',
  payment: 'Payments recorded',
};
export function shortfall(row, pending = false) {
  if (
    pending ||
    row.currency !== row.paid_currency ||
    !['GBP', 'EUR'].includes(row.currency) ||
    ![CLAIM_STATUS.partial, CLAIM_STATUS.rejected].includes(row.status)
  )
    return 0;
  const claimed = minorUnits(row.claimed),
    paid = minorUnits(row.paid);
  return claimed > paid && paid >= 0 ? claimed - paid : 0;
}
export function matchesFocus(focus, row, follow, pending, today) {
  switch (focus) {
    case 'payment': {
      const paid = minorUnits(row.paid);
      return Number.isSafeInteger(paid) && paid !== 0;
    }
    case 'due':
      return Boolean(follow?.followUpOn && follow.followUpOn <= today);
    case 'ageing':
      return (
        row.status === CLAIM_STATUS.awaiting &&
        !pending &&
        Date.parse(today) - Date.parse(row.received_date) >= 30 * 86400000
      );
    case 'difference':
      return shortfall(row, pending) > 0;
    default:
      return true;
  }
}
export function breakdown(rows, groupBy, followUps, pendingRefs, today = localToday()) {
  const groups = new Map();
  for (const row of rows) {
    const key = groupBy === 'month' ? row.received_date?.slice(0, 7) : row[groupBy];
    const group = groups.get(key) || {
      key,
      count: 0,
      attention: 0,
      paid: {},
      claimed: {},
      difference: {},
    };
    group.count++;
    const pending = pendingRefs.has(row.claim_ref);
    if (attentionReasons(row, followUps[row.claim_ref], today, pending).length) group.attention++;
    for (const [field, currency] of [
      ['claimed', row.currency],
      ['paid', row.paid_currency],
    ])
      if (currency && row[field])
        group[field][currency] = addUnits(group[field][currency] || 0, minorUnits(row[field]));
    const diff = shortfall(row, pending);
    if (diff) group.difference[row.currency] = addUnits(group.difference[row.currency] || 0, diff);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) =>
    groupBy === 'month'
      ? String(b.key).localeCompare(String(a.key))
      : b.attention - a.attention || b.count - a.count,
  );
}
/** Shared by the desktop list and CSV export. Currency amounts are sorted within currency. */
export function queryClaims(rows, query = {}, followUps = {}, members = {}, pending = []) {
  validateQuery(query);
  const dateField = query.dateField || 'received_date';
  const sort = query.sort || 'received_date';
  const direction = query.direction === 'asc' ? 1 : -1;
  const search = (query.search || '').trim().toLowerCase();
  const pendingSet = new Set(pending);
  const today = localToday();
  return rows
    .filter(
      (row) =>
        matchesFocus(
          query.focus,
          row,
          followUps[row.claim_ref],
          pendingSet.has(row.claim_ref),
          today,
        ) &&
        (!query.member || row.member === query.member) &&
        (!query.provider || row.provider === query.provider) &&
        (!query.status || row.status === statuses[query.status]) &&
        (!query.receivedMonth || row.received_date?.slice(0, 7) === query.receivedMonth) &&
        (!query.from || (row[dateField] && row[dateField] >= query.from)) &&
        (!query.to || (row[dateField] && row[dateField] <= query.to)) &&
        (!search ||
          [...Object.values(row), members[row.member]?.displayName || '']
            .join(' ')
            .toLowerCase()
            .includes(search)) &&
        (query.view !== 'attention' ||
          attentionReasons(row, followUps[row.claim_ref], undefined, pendingSet.has(row.claim_ref))
            .length > 0),
    )
    .sort((a, b) => {
      let comparison;
      if (sort === 'claimed' || sort === 'paid') {
        const currency = sort === 'paid' ? 'paid_currency' : 'currency';
        comparison =
          (a[currency] || '').localeCompare(b[currency] || '') ||
          (a[sort] === b[sort]
            ? 0
            : a[sort] === ''
              ? -1
              : b[sort] === ''
                ? 1
                : minorUnits(a[sort]) - minorUnits(b[sort]));
      } else {
        const value = (row) =>
          sort === 'member' ? members[row.member]?.displayName || row.member : row[sort] || '';
        comparison = value(a).localeCompare(value(b));
      }
      return direction * comparison || a.claim_ref.localeCompare(b.claim_ref);
    });
}
