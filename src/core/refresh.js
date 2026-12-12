import fs from 'node:fs';
import path from 'node:path';
import { ARCHIVE, checkArchivePath } from './util.js';
import { CLAIM_STATUS } from './model.js';
import { assessmentReviewed } from './claims.js';

// Only a scheduling hint. Never use a timestamp as identity or download evidence.
export function readChecks(member, archive = ARCHIVE) {
  const file = path.join(archive.raw, member, 'last-checked.json');
  checkArchivePath(file, archive);
  if (!fs.existsSync(file)) return {};
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    Object.entries(data).some(
      ([ref, date]) =>
        !/^CL\d{12}$/.test(ref) || typeof date !== 'string' || !Number.isFinite(Date.parse(date)),
    )
  )
    throw new Error('Invalid last-checked.json. Check your archive backup.');
  return data;
}
export function refreshQueue(all, regular, rows, followUps, checked, now = Date.now()) {
  const selected = new Set(regular.map((c) => c.claimId));
  const known = new Map(rows.map((row) => [row.claim_ref, row]));
  const priority = [],
    rotation = [];
  for (const claim of all) {
    const id = claim.claimId;
    const row = known.get(id);
    if (selected.has(id) || !row) continue;
    const follow = followUps[id];
    const urgent =
      follow?.pinned ||
      follow?.followUpOn ||
      ([CLAIM_STATUS.rejected, CLAIM_STATUS.partial].includes(row.status) &&
        (!follow || !assessmentReviewed(row, follow)));
    const last = Date.parse(checked[id]);
    if (!last || last > now || now - last >= (urgent ? 1 : 30) * 86400000)
      (urgent ? priority : rotation).push(claim);
  }
  const oldest = (a, b) =>
    (Date.parse(checked[a.claimId]) || 0) - (Date.parse(checked[b.claimId]) || 0) ||
    a.claimId.localeCompare(b.claimId);
  // Reserve capacity for routine reviews so a large follow-up queue cannot starve them.
  return [...regular, ...priority.sort(oldest).slice(0, 5), ...rotation.sort(oldest).slice(0, 3)];
}
