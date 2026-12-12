import { breakdown, localToday, matchesFocus, focusLabels } from '../core/claims.js';
import { fmtMoney } from '../core/money.js';

function element(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}
function button(text, action) {
  const el = document.createElement('button');
  el.type = 'button';
  el.textContent = text;
  el.onclick = action;
  return el;
}
function eventText(event, amount) {
  const change = (event.diffs || []).find((diff) => diff.field === 'paid');
  const before = change?.from ? amount(event.paid_currency, change.from) + ' → ' : '';
  return [
    event.kind,
    event.status,
    event.paid ? before + amount(event.paid_currency, event.paid) : '',
    event.payment_date ? 'Paid ' + event.payment_date : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
function when(at) {
  return new Date(at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}
export function renderTimeline(target, details, amount, open) {
  const list = document.createElement('ol');
  for (const event of [...details.history, ...details.activity].sort((a, b) =>
    b.at.localeCompare(a.at),
  )) {
    const entry = element('li', '');
    entry.append(element('small', when(event.at)), element('p', eventText(event, amount)));
    if (event.diffs?.length) {
      const fields = document.createElement('details');
      fields.append(element('summary', 'What changed'));
      for (const diff of event.diffs)
        fields.append(
          element(
            'p',
            diff.field.replaceAll('_', ' ') + ' · ' + (diff.from || '—') + ' → ' + (diff.to || '—'),
          ),
        );
      entry.append(fields);
    }
    if (event.source) {
      const link = button('Open statement · ' + event.source.file.split('/').at(-1), async () => {
        link.disabled = true;
        try {
          await open({
            claimRef: details.row.claim_ref,
            file: event.source.file,
            sha256: event.source.sha256,
          });
        } catch (error) {
          link.textContent = error.message;
        } finally {
          link.disabled = false;
        }
      });
      entry.append(link);
    }
    list.append(entry);
  }
  if (!list.children.length)
    list.append(
      element('li', 'Changes will appear here after you save a follow-up or recheck statements.'),
    );
  target.replaceChildren(list);
}
export function renderActivity(target, data, amount, open) {
  const items = data.history.filter((event) => data.members[event.member]);
  target.replaceChildren();
  let start = 0;
  function more() {
    for (const event of items.slice(start, start + 100)) {
      const text =
        when(event.at) +
        ' · ' +
        data.members[event.member].displayName +
        ' · ' +
        event.claim_ref +
        ' · ' +
        eventText(event, amount);
      target.append(button(text, () => open(event.claim_ref)));
    }
    start += 100;
    if (start < items.length) {
      const next = button('Show older changes', () => {
        const previous = next.previousElementSibling;
        next.remove();
        more();
        const first = previous?.nextElementSibling;
        if (first instanceof window.HTMLButtonElement) first.focus();
      });
      target.append(next);
    }
  }
  more();
  if (!items.length)
    target.append(element('p', 'New assessments and changes will appear here after import.'));
}
export function renderShortcuts(target, data, select) {
  const pending = new Set(data.pendingClaims.map((item) => item.claim_ref));
  const today = localToday();
  target.replaceChildren();
  for (const focus of ['due', 'ageing', 'difference']) {
    const matches = data.rows.filter((row) =>
      matchesFocus(
        focus,
        row,
        data.workspace.followUps[row.claim_ref],
        pending.has(row.claim_ref),
        today,
      ),
    );
    const link = button(focusLabels[focus] + ' · ' + matches.length, () =>
      select({ focus, sort: 'received_date', direction: 'asc' }),
    );
    link.disabled = !matches.length;
    target.append(link);
  }
}
export function renderBreakdown(target, rows, groupBy, data, amount, select) {
  const groups = breakdown(
    rows,
    groupBy,
    data.workspace.followUps,
    new Set(data.pendingClaims.map((item) => item.claim_ref)),
  );
  const money = (values) =>
    Object.entries(values)
      .map(([currency, units]) => amount(currency, fmtMoney(units)))
      .join(' · ') || '—';
  target.replaceChildren();
  for (const group of groups) {
    const { key } = group;
    const label = groupBy === 'member' ? data.members[key]?.displayName : key;
    const query = { [groupBy]: key };
    if (groupBy === 'month') {
      delete query.month;
      const end = new Date(Date.parse(key + '-01') + 32 * 86400000);
      if (key && Number.isFinite(end.getTime())) {
        end.setUTCDate(0);
        query.from = key + '-01';
        query.to = end.toISOString().slice(0, 10);
        query.dateField = 'received_date';
      }
    }
    const tr = document.createElement('tr');
    const name = document.createElement('td');
    if (label && (groupBy !== 'month' || typeof query.to === 'string'))
      name.append(button(label, () => select(query)));
    else name.textContent = 'Unlisted';
    tr.append(
      name,
      element('td', group.count),
      element('td', group.attention),
      element('td', money(group.claimed)),
      element('td', money(group.paid)),
      element('td', money(group.difference)),
    );
    target.append(tr);
  }
}
