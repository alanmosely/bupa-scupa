import { HEADERS } from './model.js';

// Resolve all candidates together. A filename, traversal order or restored timestamp
// is never evidence that an assessment supersedes a different amount.
export function selectAssessments(records, { fatalErrors, stats, defer, documents }) {
  const groups = new Map();
  for (const row of records) {
    const group = groups.get(row.claim_ref) || [];
    if (group.length && group[0].member !== row.member) {
      const message =
        row.claim_ref +
        ' appears in both ' +
        group[0].member +
        ' and ' +
        row.member +
        ' archives — refusing ambiguous ownership';
      stats.errors.push(message);
      fatalErrors.push(message);
    }
    group.push(row);
    groups.set(row.claim_ref, group);
  }
  const selected = [];
  const conflicts = new Set();
  for (const [ref, group] of groups) {
    const candidates = group.filter((row) => !row.stub);
    if (!candidates.length) {
      selected.push(group[0]);
      continue;
    }
    const date = candidates.reduce(
      (latest, row) => (row.payment_date > latest ? row.payment_date : latest),
      '',
    );
    const latest = candidates.filter((row) => !row.payment_date || row.payment_date === date);
    const first = latest[0];
    if (latest.some((row) => HEADERS.some((key) => (row[key] ?? '') !== (first[key] ?? '')))) {
      stats.errors.push(
        ref +
          ': conflicting current assessments without a clear later payment date. Check the statements and refresh this claim.',
      );
      for (const row of latest) {
        defer(row.member, ref);
        conflicts.add(row.source.file);
      }
      continue;
    }
    if (candidates.length > latest.length)
      first.warnings.push('superseded earlier statement for this ref (kept latest payment date)');
    selected.push(first);
  }
  for (const doc of documents) if (conflicts.has(doc.file)) doc.needsAttention = true;
  return selected;
}
