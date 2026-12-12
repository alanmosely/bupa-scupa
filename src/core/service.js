import { minorUnits, addUnits } from './money.js';
import { loadHistory } from './history.js';
import { readChecks } from './refresh.js';
import { lastBackup } from './backup.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  DATA,
  RAW,
  ARCHIVE,
  HEADERS,
  loadConfig,
  saveConfig,
  atomicWrite,
  ensureDir,
  checkArchivePath,
} from './util.js';
import { loadMaster, mergeRecords } from './merge.js';
import { parseRawDir, parseStatementText, pdfToText } from './parse.js';
import {
  documentHash,
  resolveDocument,
  resolveClaimPdf,
  currentClaimFiles,
  documentReviews,
  hasSupportingReview,
} from './documents.js';
import { emptyFollowUp, queryClaims, assessmentKey, assessmentReviewed } from './claims.js';
import {
  loadWorkspace,
  markChangesSeen,
  followUpVersion,
  storeFollowUp,
  saveView,
  removeView,
} from './workspace.js';
import { validatePdf } from './safety.js';
import { toCsv } from './csv.js';
import { ScupaError } from './errors.js';
export { ScupaError };

function validateNames(names) {
  if (!Array.isArray(names) || names.length < 1 || names.length > 30)
    throw new ScupaError('INVALID_INPUT', 'Enter between 1 and 30 member names.');
  if (names.some((name) => typeof name !== 'string'))
    throw new ScupaError('INVALID_INPUT', 'Member names must be text.');
  names = names.map((name) => name.trim().replace(/\s+/g, ' '));
  if (
    names.some((n) => !n || n.length > 100 || /[\x00-\x1f]/.test(n)) ||
    new Set(names.map((n) => n.toLowerCase())).size !== names.length
  ) {
    throw new ScupaError('INVALID_INPUT', 'Use distinct member names as shown in MembersWorld.');
  }
  return names;
}
export function setup(names) {
  names = validateNames(names);
  const cfg = loadConfig();
  if (Object.keys(cfg.members).length)
    throw new ScupaError(
      'ALREADY_CONFIGURED',
      'This archive already has a household. Choose another archive folder for another household.',
    );
  cfg.members = Object.fromEntries(
    names.map((displayName, i) => [
      'm_' +
        crypto.createHash('sha256').update(displayName.toLowerCase()).digest('hex').slice(0, 16),
      { displayName, self: i === 0 },
    ]),
  );
  saveConfig(cfg);
  return snapshot();
}
/** Correct display names without changing member IDs, ownership or archive paths. */
export function updateHousehold(edits) {
  const cfg = loadConfig();
  const ids = Object.keys(cfg.members);
  if (!ids.length) throw new ScupaError('SETUP_REQUIRED', 'Set up your household first.');
  if (
    !Array.isArray(edits) ||
    edits.length !== ids.length ||
    new Set(edits.map((edit) => edit?.id)).size !== ids.length ||
    edits.some((edit) => !edit || !Object.hasOwn(cfg.members, edit.id))
  ) {
    throw new ScupaError(
      'INVALID_INPUT',
      'Correct the existing household names. Members cannot be reassigned or removed.',
    );
  }
  const names = validateNames(edits.map((edit) => edit.displayName));
  const changed = edits.some((edit, index) => cfg.members[edit.id].displayName !== names[index]);
  if (!changed) return snapshot();
  const backup = path.join(DATA, 'household-backups', `household-${crypto.randomUUID()}.json`);
  atomicWrite(backup, JSON.stringify(cfg, null, 2) + '\n');
  edits.forEach((edit, index) => {
    if (cfg.members[edit.id].displayName !== names[index]) {
      cfg.members[edit.id].displayName = names[index];
      cfg.members[edit.id].needsConfirmation = true;
    }
  });
  saveConfig(cfg);
  return snapshot();
}

function readDiagnostics(archive = ARCHIVE) {
  checkArchivePath(archive.parsed, archive);
  return JSON.parse(fs.readFileSync(archive.parsed, 'utf8'));
}
export function archiveHelp() {
  let issues = [];
  const documents = [];
  try {
    const parsed = readDiagnostics();
    issues = Array.isArray(parsed.stats?.errors)
      ? parsed.stats.errors.filter((message) => typeof message === 'string').slice(0, 50)
      : [];
    for (const document of Array.isArray(parsed.documents) ? parsed.documents : []) {
      try {
        const absolute = reviewedDocumentPath(document);
        const reviews = documentReviews(path.dirname(absolute));
        const supporting = !document.readable && hasSupportingReview(reviews, document.sha256);
        const assessment = reviews.assessments[path.basename(absolute)]?.sha256 === document.sha256;
        documents.push({
          file: document.file,
          sha256: document.sha256,
          supporting,
          assessment,
          readable: document.readable === true,
          automatic: document.automatic === true,
          needsConfirmation: document.needsConfirmation === true,
          needsAttention: document.needsAttention === true,
        });
      } catch {
        // Stale or invalid diagnostics cannot authorise a document review.
      }
    }
  } catch {
    /* No prior parsing diagnostics. */
  }
  return { dataDir: DATA, issues, documents, lock: inspectLock() };
}

export function pendingClaims(archive = ARCHIVE) {
  try {
    const parsed = readDiagnostics(archive);
    const members = loadConfig(archive).members;
    return Array.isArray(parsed.pending)
      ? parsed.pending.filter(
          (item) =>
            item && Object.hasOwn(members, item.member) && /^CL\d{12}$/.test(item.claim_ref),
        )
      : [];
  } catch {
    return [];
  }
}

export function reviewedDocumentPath({ file, sha256 }) {
  const absolute = resolveDocument(file);
  if (typeof sha256 !== 'string' || documentHash(absolute) !== sha256)
    throw new ScupaError(
      'INVALID_INPUT',
      'The PDF has changed. Recheck saved PDFs before reviewing it.',
    );
  validatePdf(fs.readFileSync(absolute));
  return absolute;
}

/** Caller holds the archive lock. This decision never changes a PDF or master row. */
export function reviewDocument({ file, sha256, classification }) {
  if (![null, 'supporting', 'assessment'].includes(classification))
    throw new ScupaError('INVALID_INPUT', 'Choose a document classification.');
  const absolute = reviewedDocumentPath({ file, sha256 });
  const text = classification === null ? '' : pdfToText(process.env.SCUPA_PDFTOTEXT, absolute);
  if (classification === 'supporting' && text.trim())
    throw new ScupaError(
      'INVALID_INPUT',
      'Only image-only documents can be reviewed here. Statement parsing errors must be resolved.',
    );
  if (classification === 'assessment') {
    const records = parseStatementText(text, file.split('/')[0]);
    if (!records.length || records.some((record) => record.errors.length))
      throw new ScupaError(
        'INVALID_INPUT',
        'Only readable, valid assessments can be approved. Parsing errors must be resolved.',
      );
  }
  reviewedDocumentPath({ file, sha256 });
  const directory = path.dirname(absolute);
  const reviews = documentReviews(directory);
  const name = path.basename(absolute);
  delete reviews.supporting[name];
  delete reviews.assessments[name];
  if (classification === null) {
    for (const [reviewedName, entry] of Object.entries(reviews.supporting)) {
      if (entry.sha256 === sha256) delete reviews.supporting[reviewedName];
    }
  }
  if (classification !== null)
    reviews[classification === 'supporting' ? 'supporting' : 'assessments'][name] = {
      sha256,
      reviewedAt: new Date().toISOString(),
    };
  atomicWrite(
    path.join(directory, 'document-reviews.json'),
    JSON.stringify({ schemaVersion: 1, ...reviews }, null, 2),
  );
}

/** Only ESRCH proves that the process is gone. Permission errors remain busy. */
function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}
const recoveryOwner = /^\.scupa-recovery-(\d+)-[a-f0-9-]{36}$/;

/** @param {string} file */
function inspectOwner(file, archive = ARCHIVE) {
  try {
    checkArchivePath(file, archive);
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Number.isSafeInteger(value.pid) || value.pid < 1 || typeof value.startedAt !== 'string') {
      return { state: 'unknown', recoverable: false };
    }
    const alive = processIsAlive(value.pid);
    return { state: alive ? 'active' : 'stale', recoverable: !alive, startedAt: value.startedAt };
  } catch (error) {
    if (error.code === 'ENOENT') return { state: 'unlocked', recoverable: false };
    return { state: 'unknown', recoverable: false };
  }
}

/** @param {string} [ownMarker] */
function inspectRecovery(ownMarker, archive = ARCHIVE) {
  const { data: DATA, recoveryFile } = archive;
  try {
    // Older builds created an ownerless file at this path. Its owner cannot be verified.
    if (!fs.lstatSync(recoveryFile).isDirectory()) return { state: 'unknown', recoverable: false };
    const active = fs.readdirSync(DATA).some((entry) => {
      const match = recoveryOwner.exec(entry);
      return match && entry !== ownMarker && processIsAlive(Number(match[1]));
    });
    return active ? { state: 'active', recoverable: false } : { state: 'stale', recoverable: true };
  } catch (error) {
    if (error.code === 'ENOENT') return { state: 'unlocked', recoverable: false };
    return { state: 'unknown', recoverable: false };
  }
}

export function inspectLock(archive = ARCHIVE) {
  const recovery = inspectRecovery(undefined, archive);
  return recovery.state === 'unlocked' ? inspectOwner(archive.lockFile, archive) : recovery;
}

export function recoverLock(archive = ARCHIVE) {
  const { data: DATA, lockFile, recoveryFile } = archive;
  ensureDir(DATA, archive);
  const ownerName = `.scupa-recovery-${process.pid}-${crypto.randomUUID()}`;
  const ownerFile = path.join(DATA, ownerName);
  const busy = () =>
    new ScupaError('BUSY', 'Another recovery is in progress or cannot be verified.');
  let ownsRecovery = false;
  let recovered = false;
  try {
    fs.writeFileSync(ownerFile, '', { flag: 'wx', mode: 0o600 });
    // Publish our intent before looking for competitors. Overlapping recoveries
    // can both yield, but cannot both pass this check. Names are never reused.
    for (const entry of fs.readdirSync(DATA)) {
      const match = recoveryOwner.exec(entry);
      if (!match || entry === ownerName) continue;
      if (processIsAlive(Number(match[1]))) throw busy();
      fs.rmSync(path.join(DATA, entry), { force: true });
    }

    const guard = inspectRecovery(ownerName, archive);
    if (guard.recoverable) {
      fs.rmdirSync(recoveryFile);
      recovered = true;
    } else if (guard.state !== 'unlocked') {
      throw busy();
    }

    // Keep the original guard path so older writers also stop. The owner PID
    // is already published in the marker name when the directory appears.
    try {
      fs.mkdirSync(recoveryFile);
      ownsRecovery = true;
    } catch (error) {
      if (error.code === 'EEXIST') throw busy();
      throw error;
    }
    const lock = inspectOwner(lockFile, archive);
    if (lock.state === 'unlocked') return { recovered };
    if (!lock.recoverable)
      throw new ScupaError(
        'BUSY',
        'SCUPA cannot safely release this lock. Close the other SCUPA window, then try again.',
      );
    // All writers honour the recovery guard. A new lock cannot replace this one.
    fs.unlinkSync(lockFile);
    return { recovered: true };
  } finally {
    try {
      if (ownsRecovery) fs.rmdirSync(recoveryFile);
    } finally {
      fs.rmSync(ownerFile, { force: true });
    }
  }
}
export function acknowledgeChanges(count) {
  if (count !== changeEvents().length)
    throw new ScupaError(
      'INVALID_INPUT',
      'More changes arrived. Reopen the archive to review them.',
    );
  markChangesSeen(count);
  return snapshot();
}
function changeEvents(archive = ARCHIVE) {
  return loadHistory(archive).filter((item) => item.kind !== 'Source verified');
}
export function snapshot(archive = ARCHIVE) {
  const events = changeEvents(archive);
  const workspace = loadWorkspace(archive);
  const cfg = loadConfig(archive);
  const rows = loadMaster(archive.master, cfg.members, archive);
  /** @type {Record<string, {claimed: number, paid: number, claims: number}>} */
  const totals = {};
  for (const row of rows) {
    if (!row.currency || !row.paid_currency || !row.paid || !row.claimed) continue;
    for (const currency of new Set([row.currency, row.paid_currency])) {
      const t = (totals[currency] ??= { claimed: 0, paid: 0, claims: 0 });
      if (currency === row.currency) t.claimed = addUnits(t.claimed, minorUnits(row.claimed));
      if (currency === row.paid_currency) t.paid = addUnits(t.paid, minorUnits(row.paid));
      t.claims++;
    }
  }
  for (const t of Object.values(totals)) {
    t.claimed /= 100;
    t.paid /= 100;
  }
  return {
    lastBackup: lastBackup(archive),
    workspace,
    changeCount: events.length,
    history: events.slice(-Math.max(150, events.length - (workspace.seenChanges || 0))).reverse(),
    pendingClaims: pendingClaims(archive),
    schemaVersion: 1,
    dataDir: archive.data,
    configured: !!Object.keys(cfg.members).length,
    members: cfg.members,
    rows,
    totals,
    lastSync: cfg.lastSync || null,
    awaiting: rows.filter((r) => /^No statement/i.test(r.status)).length,
  };
}
export function acquireLock(archive = ARCHIVE) {
  const { data: DATA, lockFile, recoveryFile } = archive;
  ensureDir(DATA, archive);
  if (inspectRecovery(undefined, archive).recoverable) recoverLock(archive);
  if (fs.existsSync(recoveryFile))
    throw new ScupaError('BUSY', 'Archive recovery is in progress. Please try again shortly.');
  try {
    fs.writeFileSync(
      lockFile,
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
      { flag: 'wx', mode: 0o600 },
    );
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new ScupaError(
      'BUSY',
      'This archive is locked by another operation. Close other SCUPA windows, then open Archive help to check for an interrupted run.',
    );
  }
  if (fs.existsSync(recoveryFile)) {
    fs.unlinkSync(lockFile);
    throw new ScupaError('BUSY', 'Archive recovery is in progress. Please try again shortly.');
  }
  return () => fs.unlinkSync(lockFile);
}
export function reparse({ dryRun = false, checkCancelled = () => {}, archive = ARCHIVE } = {}) {
  checkCancelled();
  if (!Object.keys(loadConfig(archive).members).length)
    throw new ScupaError('SETUP_REQUIRED', 'Set up your household first.');
  const result = parseRawDir({ checkCancelled, archive });
  if (result.fatalErrors.length)
    throw new ScupaError(
      'PARSE_FAILED',
      'Some statements could not be safely parsed. Your master records are unchanged. Open Archive help to review the affected files.',
    );
  checkCancelled();
  const merged = mergeRecords(result.records, { dryRun, archive });
  const changes = {
    added: merged.added.map((record) =>
      Object.fromEntries(HEADERS.map((field) => [field, record[field] ?? ''])),
    ),
    updated: merged.updated.map(({ rec, diffs }) => ({
      member: rec.member,
      claim_ref: rec.claim_ref,
      diffs,
    })),
  };
  return {
    added: merged.added.length,
    updated: merged.updated.length,
    changes,
    warnings: merged.warnings,
    ...(merged.reportPending ? { reportPending: true } : {}),
    reviewRequired: result.pending.length,
    parsed: result.stats,
    dryRun,
  };
}
export function spreadsheetCsv(rows) {
  // Neutralise formulas even when a cell has leading whitespace or a control character.
  const safe = rows.map((row) =>
    Object.fromEntries(
      HEADERS.map((h) => {
        let value = String(row[h] ?? '');
        const amount = (h === 'claimed' || h === 'paid') && Number.isSafeInteger(minorUnits(value));
        if (!amount && /^[\s\x00-\x1f]*[=+\-@]/.test(value)) value = "'" + value;
        return [h, value];
      }),
    ),
  );
  return '\ufeff' + toCsv(safe, HEADERS);
}
function assertExportOutsideArchive(file, archive) {
  const relative = path.relative(archive, file);
  if (
    !relative ||
    (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
  ) {
    throw new ScupaError(
      'INVALID_INPUT',
      'Export outside the archive folder to protect the master records.',
    );
  }
}
export function exportCsv(file, query = {}) {
  if (!path.isAbsolute(file))
    throw new ScupaError('INVALID_INPUT', 'The export path must be absolute.');
  assertExportOutsideArchive(file, DATA);
  // Resolve junctions before comparing or writing so an alternate archive path
  // cannot turn an export into a new file inside the archive.
  const destination = path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
  const archive = fs.existsSync(DATA) ? fs.realpathSync(DATA) : DATA;
  assertExportOutsideArchive(destination, archive);
  if (fs.existsSync(destination))
    throw new ScupaError('FILE_EXISTS', 'Choose a new export filename.');
  const rows = queryClaims(
    loadMaster(),
    query,
    loadWorkspace().followUps,
    loadConfig().members,
    pendingClaims().map((item) => item.claim_ref),
  );
  fs.writeFileSync(destination, spreadsheetCsv(rows), { flag: 'wx', mode: 0o600 });
  return { file, rows: rows.length };
}

function knownClaim(claimRef) {
  if (typeof claimRef !== 'string' || !/^CL\d{12}$/.test(claimRef))
    throw new ScupaError('INVALID_INPUT', 'Choose a claim in this archive.');
  const row = loadMaster().find((claim) => claim.claim_ref === claimRef);
  if (!row || !Object.hasOwn(loadConfig().members, row.member))
    throw new ScupaError('INVALID_INPUT', 'Choose a claim in this archive.');
  return row;
}
function relatedStatementDocuments(row) {
  try {
    const parsed = readDiagnostics();
    return (Array.isArray(parsed.documents) ? parsed.documents : []).filter(
      (document) =>
        document &&
        typeof document.file === 'string' &&
        document.file.startsWith(`${row.member}/`) &&
        !document.file.startsWith(`${row.member}/${row.claim_ref}/`) &&
        Array.isArray(document.claimRefs) &&
        document.claimRefs.includes(row.claim_ref) &&
        typeof document.sha256 === 'string',
    );
  } catch {
    // Older diagnostics have no cross-claim index until saved PDFs are rechecked.
    return [];
  }
}
export function claimDetails({ claimRef }) {
  const row = knownClaim(claimRef);
  const directory = path.join(RAW, row.member, claimRef);
  const documents = [];
  let documentError = '';
  const files = new Map();
  try {
    checkArchivePath(directory);
    if (fs.existsSync(directory)) {
      for (const name of currentClaimFiles(directory)) {
        const file = `${row.member}/${claimRef}/${name}`;
        try {
          files.set(file, documentHash(resolveClaimPdf(file)));
        } catch (error) {
          // A changed PDF must not hide the other verified documents.
          documentError = error.message;
        }
      }
    }
  } catch (error) {
    documentError = error.message;
  }
  for (const document of relatedStatementDocuments(row)) files.set(document.file, document.sha256);
  for (const [file, sha256] of files) {
    try {
      claimDocumentPath({ claimRef, file, sha256 });
      const name = file.split('/')[2];
      documents.push({
        file,
        name,
        sha256,
        kind: !file.startsWith(`${row.member}/${claimRef}/`)
          ? 'Related statement document'
          : /^supporting_/i.test(name)
            ? 'Supporting document'
            : 'Statement document',
      });
    } catch (error) {
      documentError = error.message;
    }
  }
  const workspace = loadWorkspace();
  const saved = workspace.followUps[claimRef];
  const followUp = saved || emptyFollowUp();
  return {
    row,
    checkedAt: readChecks(row.member)[claimRef] || null,
    history: loadHistory().filter(
      (event) => event.member === row.member && event.claim_ref === claimRef,
    ),
    activity: (workspace.activity || []).filter((event) => event.claimRef === claimRef),
    followUpVersion: followUpVersion(saved),
    followUp: {
      ...followUp,
      reviewed: assessmentReviewed(row, followUp),
      assessmentKey: assessmentKey(row),
    },
    documents,
    documentError,
  };
}
export function historicalStatement({ claimRef, file, sha256 }) {
  const row = knownClaim(claimRef);
  if (
    !loadHistory().some(
      (e) =>
        e.claim_ref === claimRef &&
        e.member === row.member &&
        e.source &&
        e.source.file === file &&
        e.source.sha256 === sha256,
    )
  )
    throw new ScupaError('INVALID_INPUT', 'Choose a recorded statement.');
  const absolute = resolveClaimPdf(file, true);
  if (documentHash(absolute) !== sha256)
    throw new ScupaError('INVALID_INPUT', 'Statement has changed. Check your backup.');
  validatePdf(fs.readFileSync(absolute));
  if (
    !parseStatementText(pdfToText(process.env.SCUPA_PDFTOTEXT, absolute), row.member).some(
      (record) => record.claim_ref === claimRef,
    )
  )
    throw new ScupaError('INVALID_INPUT', 'Statement does not contain this claim.');
  return absolute;
}
export function claimDocumentPath({ claimRef, file, sha256 }) {
  const row = knownClaim(claimRef);
  const ownFolder = typeof file === 'string' && file.startsWith(`${row.member}/${claimRef}/`);
  const related =
    !ownFolder &&
    relatedStatementDocuments(row).some(
      (document) => document.file === file && document.sha256 === sha256,
    );
  if (!ownFolder && !related)
    throw new ScupaError('INVALID_INPUT', 'Choose a document belonging to this claim.');
  const absolute = ownFolder ? resolveClaimPdf(file) : resolveDocument(file);
  if (typeof sha256 !== 'string' || documentHash(absolute) !== sha256)
    throw new ScupaError('INVALID_INPUT', 'The PDF has changed. Reopen the claim details.');
  validatePdf(fs.readFileSync(absolute));
  // The diagnostic index is only a hint. Re-extract the unchanged current PDF
  // before allowing a cross-folder link, so edited metadata cannot invent one.
  if (
    related &&
    !parseStatementText(pdfToText(process.env.SCUPA_PDFTOTEXT, absolute), row.member).some(
      (record) => record.claim_ref === claimRef,
    )
  )
    throw new ScupaError('INVALID_INPUT', 'Choose a document belonging to this claim.');
  return absolute;
}
/** Caller holds the archive lock. */
export function updateFollowUp({ claimRef, followUp, expectedVersion }) {
  const row = knownClaim(claimRef);
  if (followUp?.reviewed && followUp.assessmentKey !== assessmentKey(row))
    throw new ScupaError(
      'INVALID_INPUT',
      'This assessment has changed. Reopen the claim details before marking it reviewed.',
    );
  const version = storeFollowUp(
    claimRef,
    { ...followUp, assessmentKey: assessmentKey(row) },
    expectedVersion,
  );
  return { ...snapshot(), followUpVersion: version };
}
export function saveClaimView({ name, query }) {
  saveView(name, query);
  return snapshot();
}
export function removeClaimView({ id }) {
  removeView(id);
  return snapshot();
}
export function status(archive = ARCHIVE) {
  const cfg = loadConfig(archive);
  return {
    schemaVersion: 1,
    configured: !!Object.keys(cfg.members).length,
    dataDir: archive.data,
    members: Object.entries(cfg.members).map(([id, m]) => ({ id, displayName: m.displayName })),
    claimCount: loadMaster(archive.master, cfg.members, archive).length,
    lastSync: cfg.lastSync || null,
    locked: inspectLock(archive).state !== 'unlocked',
  };
}
