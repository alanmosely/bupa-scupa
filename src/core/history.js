import path from 'node:path';
import fs from 'node:fs';
import { ARCHIVE, checkArchivePath, atomicWrite } from './util.js';
import { HEADERS } from './model.js';
import { minorUnits } from './money.js';

const fileFor = (archive) => path.join(path.dirname(archive.master), 'history.json');
function validEvent(event) {
  const source = event?.source;
  return (
    event &&
    /^[a-z0-9_]{1,64}$/.test(event.member) &&
    /^CL\d{12}$/.test(event.claim_ref) &&
    typeof event.at === 'string' &&
    Number.isFinite(Date.parse(event.at)) &&
    ['Added', 'Reassessed', 'Source verified'].includes(event.kind) &&
    ['paid', 'claimed', 'currency', 'paid_currency', 'status', 'payment_date'].every(
      (key) => typeof event[key] === 'string',
    ) &&
    Array.isArray(event.diffs) &&
    event.diffs.every(
      (diff) =>
        diff &&
        HEADERS.includes(diff.field) &&
        typeof diff.from === 'string' &&
        typeof diff.to === 'string',
    ) &&
    (!source ||
      (typeof source.file === 'string' &&
        source.file.startsWith(event.member + '/') &&
        /^[a-z0-9_]+\/CL\d{12}\/statement_\d+_[A-Za-z0-9._-]+\.pdf$/i.test(source.file) &&
        /^[a-f0-9]{64}$/.test(source.sha256)))
  );
}
export function loadHistory(archive = ARCHIVE) {
  const file = fileFor(archive);
  checkArchivePath(file, archive);
  if (!fs.existsSync(file)) return [];
  const history = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (
    history?.schemaVersion !== 1 ||
    !Array.isArray(history.events) ||
    !history.events.every(validEvent)
  )
    throw new Error('Invalid assessment history. Keep the archive and check your backup.');
  return history.events;
}
export function nextEvents(records, added, updated, existing) {
  const previous = new Map(existing.map((event) => [event.claim_ref, event]));
  const changes = new Map(updated.map((entry) => [entry.rec.claim_ref, entry.diffs]));
  const additions = new Set(added.map((row) => row.claim_ref));
  const at = new Date().toISOString();
  const events = [];
  for (const row of records) {
    const { member, claim_ref, source } = row;
    const prior = previous.get(claim_ref);
    const diffs = changes.get(claim_ref);
    const kind = additions.has(claim_ref) ? 'Added' : diffs ? 'Reassessed' : 'Source verified';
    if (
      kind === 'Source verified' &&
      (!source ||
        (prior?.source?.sha256 === source.sha256 &&
          prior.source.file === source.file &&
          minorUnits(prior.paid) === minorUnits(row.paid)))
    )
      continue;
    const item = {
      at,
      kind,
      member,
      claim_ref,
      source,
      diffs: diffs || [],
      claimed: row.claimed || '',
      paid: row.paid || '',
      currency: row.currency || '',
      paid_currency: row.paid_currency || '',
      payment_date: row.payment_date || '',
      status: row.status,
    };
    if (!validEvent(item)) throw new Error('Cannot save an invalid assessment event.');
    events.push(item);
  }
  return events;
}
// Use the same recovery journal as the master. Replaying after interruption is idempotent.
export function appendHistory(batch, events, archive = ARCHIVE) {
  if (!Array.isArray(events) || !events.every(validEvent))
    throw new Error('Invalid pending assessment history.');
  const previous = loadHistory(archive);
  if (previous.some((event) => event.batch === batch)) return;
  atomicWrite(
    fileFor(archive),
    JSON.stringify({
      schemaVersion: 1,
      events: [...previous, ...events.map((item) => ({ ...item, batch }))],
    }),
    archive,
  );
}
