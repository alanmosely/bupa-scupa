import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { BUPA_ORIGIN, HEADERS } from './model.js';
export { HEADERS };

export function archivePaths(root) {
  const data = path.resolve(root);
  return Object.freeze({
    data,
    lockFile: path.join(data, '.scupa-lock'),
    recoveryFile: path.join(data, '.scupa-recovery'),
    raw: path.join(data, 'raw'),
    master: path.join(data, 'master', 'claims.csv'),
    parsed: path.join(data, 'parsed.json'),
    reports: path.join(data, 'reports'),
    workspace: path.join(data, 'workspace.json'),
  });
}
export const ARCHIVE = archivePaths(
  process.env.SCUPA_DATA_DIR || path.join(os.homedir(), 'Documents', 'BUPA SCUPA'),
);
export const { data: DATA, raw: RAW, master: MASTER, parsed: PARSED, reports: REPORTS } = ARCHIVE;
// The selected root may itself be an alias. Never follow a junction or symlink
// below it, including when a parent of a new file already exists.
export function checkArchivePath(file, archive = ARCHIVE) {
  const relative = path.relative(archive.data, file);
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith('..' + path.sep) ||
    path.isAbsolute(relative)
  )
    return;
  let current = archive.data;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink())
      throw new Error('Linked archive files and folders are not supported.');
  }
}
export function ensureDir(directory, archive = ARCHIVE) {
  checkArchivePath(directory, archive);
  fs.mkdirSync(directory, { recursive: true });
}
export function atomicWrite(file, contents, archive = ARCHIVE) {
  checkArchivePath(file, archive);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temporary, contents, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}
/** @returns {import('./model.js').Household} */
export function loadConfig(archive = ARCHIVE) {
  const file = path.join(archive.data, 'household.json');
  checkArchivePath(file, archive);
  const cfg = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, 'utf8'))
    : {
        schemaVersion: 1,
        baseUrl: BUPA_ORIGIN,
        members: {},
        watchlist: [],
      };
  if (
    cfg?.schemaVersion !== 1 ||
    cfg.baseUrl !== BUPA_ORIGIN ||
    (cfg.lastSync != null &&
      (typeof cfg.lastSync !== 'string' || !Number.isFinite(Date.parse(cfg.lastSync)))) ||
    !cfg.members ||
    Array.isArray(cfg.members) ||
    typeof cfg.members !== 'object'
  )
    throw new Error('Unsupported or invalid household configuration.');
  for (const [id, member] of Object.entries(cfg.members)) {
    if (
      !/^[a-z0-9_]{1,64}$/.test(id) ||
      !member ||
      (member.self !== undefined && typeof member.self !== 'boolean') ||
      (member.needsConfirmation !== undefined && typeof member.needsConfirmation !== 'boolean') ||
      typeof member.displayName !== 'string' ||
      !member.displayName.trim() ||
      member.displayName.length > 100 ||
      /[\x00-\x1f]/.test(member.displayName)
    )
      throw new Error('Invalid member configuration.');
  }
  const members = Object.values(cfg.members);
  if (
    members.length > 30 ||
    (members.length && members.filter((m) => m.self === true).length !== 1) ||
    (members.length && members[0].self !== true)
  )
    throw new Error('The household must list one account holder first.');
  if (new Set(members.map((m) => m.displayName.trim().toLowerCase())).size !== members.length)
    throw new Error('Member names must be distinct.');
  return cfg;
}
export function saveConfig(cfg) {
  atomicWrite(path.join(DATA, 'household.json'), JSON.stringify(cfg, null, 2) + '\n');
}
export const memberOrder = (cfg) => Object.keys(cfg.members);
export function refToDate(ref) {
  const m = /^CL(\d{2})(\d{2})(\d{2})\d{6}$/.exec(ref || '');
  return m ? `20${m[1]}-${m[2]}-${m[3]}` : '';
}
export function sinceFromRef(ref, overlapDays) {
  const iso = refToDate(ref);
  if (!iso) return '000000';
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - overlapDays);
  return d.toISOString().slice(2, 10).replaceAll('-', '');
}
export function ddmmyyyyToIso(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((s || '').trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
}
export const md5 = (data) => crypto.createHash('md5').update(data).digest('hex');
export const todayIso = () => new Date().toISOString().slice(0, 10);
export const nowStamp = () => new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
