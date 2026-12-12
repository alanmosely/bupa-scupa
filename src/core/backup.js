import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ARCHIVE, archivePaths, atomicWrite, checkArchivePath, loadConfig } from './util.js';
import { loadMaster } from './merge.js';
import { loadHistory } from './history.js';
import { currentClaimFiles, documentReviews } from './documents.js';
import { loadWorkspace } from './workspace.js';
import { readChecks } from './refresh.js';
import { validatePdf, PDF_SIZE_LIMIT } from './safety.js';

const receipt = 'last-backup.json';
const digest = (data) => crypto.createHash('sha256').update(data).digest('hex');
const managed = new Set([
  'raw',
  'master',
  'household-backups',
  'reports',
  'household.json',
  'parsed.json',
  'workspace.json',
]);
const requireSafe = (condition, message) => {
  if (!condition) throw new Error(message);
};
function outside(root, parent) {
  const relative = path.relative(fs.realpathSync(root), fs.realpathSync(parent));
  requireSafe(
    path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep),
    'Choose a private location outside the archive and backup.',
  );
}
export function lastBackup(archive = ARCHIVE) {
  const file = path.join(archive.data, receipt);
  checkArchivePath(file, archive);
  if (!fs.existsSync(file)) return null;
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return typeof value.at === 'string' && Number.isFinite(Date.parse(value.at)) ? value.at : null;
  } catch {
    return null;
  }
}

// Enumerate the actual tree, never use a path supplied by a manifest.
export function inspectArchive(archive = ARCHIVE, strict = false) {
  const entries = [];
  const directories = [];
  let pdfs = 0;
  function walk(dir) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (dir === archive.data && !managed.has(item.name)) {
        // On Windows a differently cased name still resolves when SCUPA opens it.
        // Omitting it from both the inventory and the copy would pass verification.
        const canonical = item.name.toLowerCase();
        requireSafe(
          !managed.has(canonical),
          `Unexpected archive name ${item.name}. Expected ${canonical}. Check the spelling and case.`,
        );
        if (strict) throw new Error('Unexpected entry in backup archive.');
        continue;
      }
      const file = path.join(dir, item.name);
      const relative = path.relative(archive.data, file).split(path.sep).join('/');
      requireSafe(
        !item.isSymbolicLink() && !/[\\:]/.test(relative),
        'Cannot back up links or unsafe paths.',
      );
      if (item.isDirectory()) {
        directories.push(relative);
        walk(file);
        continue;
      }
      requireSafe(item.isFile(), 'Unexpected archive entry.');
      const size = fs.statSync(file).size;
      const pdf = /\.pdf$/i.test(file);
      if (pdf) requireSafe(size <= PDF_SIZE_LIMIT, 'PDF exceeds size limit.');
      const bytes = fs.readFileSync(file);
      if (pdf) {
        validatePdf(bytes);
        pdfs++;
      }
      entries.push({ file: relative, size, sha256: digest(bytes) });
    }
  }
  walk(archive.data);
  requireSafe(
    fs.existsSync(path.join(archive.data, 'household.json')),
    'Choose a configured archive.',
  );
  const { members } = loadConfig(archive);
  const rows = loadMaster(archive.master, members, archive);
  loadWorkspace(archive);
  const byRef = new Map(rows.map((row) => [row.claim_ref, row.member]));
  const hashes = new Map(entries.map((item) => [item.file, item.sha256]));
  const history = loadHistory(archive);
  for (const event of history) {
    requireSafe(
      byRef.get(event.claim_ref) === event.member,
      'History and master ownership disagree.',
    );
    if (event.source)
      requireSafe(
        hashes.get('raw/' + event.source.file) === event.source.sha256,
        'A recorded statement is missing or changed. Check an earlier backup.',
      );
  }
  for (const member of Object.keys(members)) readChecks(member, archive);
  for (const dir of directories) {
    const [root, member, ref, ...extra] = dir.split('/');
    if (root !== 'raw' || !member || extra.length) continue;
    requireSafe(Object.hasOwn(members, member), 'Unknown member in the PDF archive.');
    if (!ref) continue;
    requireSafe(
      /^CL\d{12}$/.test(ref) && (!byRef.has(ref) || byRef.get(ref) === member),
      'Ambiguous claim folder ownership.',
    );
    byRef.set(ref, member);
    const folder = path.join(archive.data, dir);
    currentClaimFiles(folder);
    documentReviews(folder);
  }
  for (const item of entries)
    if (/^raw\/[^/]+\/CL\d{12}\/current\.json$/i.test(item.file)) {
      const metadata = JSON.parse(fs.readFileSync(path.join(archive.data, item.file), 'utf8'));
      for (const name of metadata.files)
        if (metadata.hashes)
          requireSafe(
            hashes.get(path.posix.join(path.posix.dirname(item.file), name)) ===
              metadata.hashes[name],
            'A current PDF has changed.',
          );
    }
  const index = {
    directories: directories.sort(),
    entries: entries.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)),
  };
  return {
    claims: rows.length,
    pdfs,
    files: entries.length,
    index,
    checksum: digest(JSON.stringify(index)),
  };
}
function copyArchive(source, destination, summary) {
  fs.mkdirSync(destination);
  for (const dir of summary.index.directories)
    fs.mkdirSync(path.join(destination, dir), { recursive: true });
  for (const entry of summary.index.entries) {
    const file = path.join(source.data, entry.file);
    checkArchivePath(file, source);
    fs.copyFileSync(file, path.join(destination, entry.file), fs.constants.COPYFILE_EXCL);
  }
  const copied = inspectArchive(archivePaths(destination), true);
  requireSafe(
    copied.checksum === summary.checksum,
    'Verification failed. Keep the original archive.',
  );
}
/** @param {ReturnType<typeof inspectArchive>} data */
function summaryOf({ index: _index, ...summary }) {
  return summary;
}
export function checkIntegrity(archive = ARCHIVE) {
  return summaryOf(inspectArchive(archive));
}
export function verifyBackup(folder) {
  const file = path.join(folder, 'verification.json');
  const source = path.join(folder, 'archive');
  requireSafe(
    fs.lstatSync(file).isFile() && fs.lstatSync(source).isDirectory(),
    'Select the complete backup folder.',
  );
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  const actual = inspectArchive(archivePaths(source), true);
  requireSafe(
    manifest?.schemaVersion === 1 &&
      manifest.checksum === actual.checksum &&
      digest(JSON.stringify(manifest.index)) === actual.checksum &&
      typeof manifest.at === 'string' &&
      Number.isFinite(Date.parse(manifest.at)),
    'Backup verification failed. Files are missing, extra or changed.',
  );
  return { ...summaryOf(actual), at: manifest.at };
}
export function createBackup(parent, archive = ARCHIVE) {
  outside(archive.data, parent);
  const summary = inspectArchive(archive);
  const at = new Date().toISOString();
  const folder = fs.mkdtempSync(path.join(parent, 'SCUPA-backup-' + at.slice(0, 10) + '-'));
  copyArchive(archive, path.join(folder, 'archive'), summary);
  atomicWrite(
    path.join(folder, 'verification.json'),
    JSON.stringify({ schemaVersion: 1, at, ...summary }),
  );
  const result = verifyBackup(folder);
  atomicWrite(path.join(archive.data, receipt), JSON.stringify({ at, checksum: result.checksum }));
  return { ...result, folder };
}
export function restoreBackup(folder, parent, expected, archive = ARCHIVE) {
  outside(folder, parent);
  if (fs.existsSync(archive.data)) outside(archive.data, parent);
  const preview = verifyBackup(folder);
  requireSafe(expected === preview.checksum, 'The backup has changed. Preview it again.');
  const source = archivePaths(path.join(folder, 'archive'));
  const summary = inspectArchive(source, true);
  requireSafe(expected === summary.checksum, 'The backup has changed. Preview it again.');
  const container = fs.mkdtempSync(path.join(parent, 'SCUPA-restore-'));
  const staging = path.join(container, 'incomplete');
  copyArchive(source, staging, summary);
  const target = path.join(container, 'archive');
  fs.renameSync(staging, target);
  return { ...preview, folder: target };
}
