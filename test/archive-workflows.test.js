import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { REF, OTHER, syntheticPdf, statement } from './fixtures.js';
import { execute } from '../src/agent.js';
import { archivePaths } from '../src/core/util.js';
import { parseRawDir } from '../src/core/parse.js';
import { loadHistory } from '../src/core/history.js';
import { documentHash } from '../src/core/documents.js';
import { downloadProgress } from '../src/core/download-progress.js';
import { createBackup, verifyBackup, restoreBackup, checkIntegrity } from '../src/core/backup.js';
import { queryClaims, shortfall, breakdown } from '../src/core/claims.js';
import { refreshQueue } from '../src/core/refresh.js';
import { minorUnits, fmtMoney } from '../src/core/money.js';
import { CLAIM_STATUS, HEADERS } from '../src/core/model.js';
import { toCsv } from '../src/core/csv.js';
import { snapshot } from '../src/core/service.js';
import { signingConfig } from '../scripts/build-signed.js';

test('signed build requires a fingerprint and retains the source-owned portable launcher', () => {
  for (const invalid of [undefined, '', 'not-a-certificate', 'a'.repeat(41)])
    assert.throws(() => signingConfig(invalid));
  const config = signingConfig('a'.repeat(40));
  assert.equal(config.forceCodeSigning, true);
  assert.equal(config.win.signExecutable, true);
  assert.deepEqual(config.win.signtoolOptions, {
    certificateSha1: 'A'.repeat(40),
    signingHashAlgorithms: ['sha256'],
  });
  assert.equal(config.nsis.script, 'scripts/portable.nsi');
  assert.deepEqual(config.win.target, ['nsis', 'zip']);
});

const reader = path.resolve('vendor/xpdf/pdftotext.exe');
const pdfTest = { skip: !fs.existsSync(reader) && !process.env.SCUPA_REQUIRE_PDF_TESTS };
function fixture() {
  fs.mkdirSync('.cache/tests', { recursive: true });
  const root = fs.mkdtempSync(path.resolve('.cache/tests/workflows-'));
  const archive = archivePaths(path.join(root, 'live'));
  const dir = path.join(archive.raw, 'demo', REF);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(archive.data, 'household.json'),
    JSON.stringify({
      schemaVersion: 1,
      baseUrl: 'https://membersworld.bupaglobal.com',
      members: { demo: { displayName: 'Example', self: true } },
      watchlist: [],
    }),
  );
  const save = (name, text) => fs.writeFileSync(path.join(dir, name), syntheticPdf(text));
  const select = (...files) =>
    fs.writeFileSync(path.join(dir, 'current.json'), JSON.stringify({ schemaVersion: 1, files }));
  const run = (dryRun = false) => execute('parse', { dataDir: archive.data, dryRun });
  return { root, archive, dir, save, select, run };
}
const a = 'statement_1_demo.pdf',
  b = 'statement_2_demo.pdf';
test(
  'a failed report is replayed without duplicating the assessment in history',
  pdfTest,
  async () => {
    const { archive, save, run } = fixture();
    save(a, statement());
    fs.writeFileSync(archive.reports, 'temporarily unavailable');
    const first = await run();
    assert.equal(first.reportPending, true);
    const journal = archive.master + '.pending-report.json';
    assert.equal(fs.existsSync(journal), true);
    assert.equal(loadHistory(archive).length, 1);
    fs.renameSync(archive.reports, path.join(archive.data, 'simulated-obstruction'));
    assert.equal((await run()).updated, 0);
    assert.equal(fs.existsSync(journal), false);
    assert.equal(loadHistory(archive).length, 1);
    assert.equal(fs.readdirSync(archive.reports).length, 1);
  },
);
test('a damaged history prevents reassessment and preserves master bytes', pdfTest, async () => {
  const { archive, save, select, run } = fixture();
  save(a, statement());
  select(a);
  await run();
  const before = fs.readFileSync(archive.master);
  const filename = path.join(path.dirname(archive.master), 'history.json');
  const history = JSON.parse(fs.readFileSync(filename, 'utf8'));
  history.events[0].source.file = '../other.pdf';
  fs.writeFileSync(filename, JSON.stringify(history));
  save(b, statement({ paid: '45.00' }));
  select(b);
  await assert.rejects(run(), /Invalid assessment history/);
  assert.deepEqual(fs.readFileSync(archive.master), before);
});
test('a missing or extra PDF in a backup cannot be restored', pdfTest, async () => {
  const { root, archive, save, run } = fixture();
  save(a, statement());
  await run();
  const copy = createBackup(root, archive);
  const original = path.join(copy.folder, 'archive', 'raw', 'demo', REF, a);
  const extra = path.join(path.dirname(original), b);
  fs.copyFileSync(original, extra, fs.constants.COPYFILE_EXCL);
  assert.throws(() => verifyBackup(copy.folder), /verification failed/);
  fs.renameSync(original, path.join(root, 'temporary-test.pdf'));
  assert.throws(
    () => restoreBackup(copy.folder, root, copy.checksum, archive),
    /missing or changed/,
  );
});
test('a backup cannot silently omit a managed directory or file with different casing', () => {
  for (const name of [
    'Raw',
    'Master',
    'Reports',
    'Household-Backups',
    'Workspace.json',
    'Parsed.json',
  ]) {
    const { root, archive, save } = fixture();
    save(a, statement());
    const target = path.join(archive.data, name);
    if (name === 'Raw') {
      const intermediate = path.join(archive.data, 'temporary');
      fs.renameSync(archive.raw, intermediate);
      fs.renameSync(intermediate, target);
    } else if (name.endsWith('.json')) {
      fs.writeFileSync(target, JSON.stringify({ schemaVersion: 1, followUps: {}, savedViews: [] }));
    } else {
      fs.mkdirSync(target);
    }
    assert.throws(() => checkIntegrity(archive), /Unexpected archive name/);
    assert.throws(() => createBackup(root, archive), /Unexpected archive name/);
    assert.equal(fs.existsSync(path.join(archive.data, 'last-backup.json')), false);
    assert.deepEqual(fs.readdirSync(root), ['live']);
  }
});
test('legacy resume checks recorded hashes before accepting any part of a selection', () => {
  const { dir, save } = fixture();
  const files = [a, b].map((filename, i) => ({
    filename,
    href: `https://membersworld.bupaglobal.com/api/sitecore/Plan/DownloadFile?fileId=${i}`,
  }));
  save(a, statement());
  save(b, statement({ paid: '65.00' }));
  const current = path.join(dir, 'current.json');
  const hashes = Object.fromEntries(
    [a, b].map((name) => [name, documentHash(path.join(dir, name))]),
  );
  fs.writeFileSync(current, JSON.stringify({ schemaVersion: 1, files: [a, b], hashes }));
  const options = { now: Date.now() + 1000 };
  save(b, statement({ paid: '45.00' }));
  const progress = downloadProgress(dir, files, options);
  for (const file of files) assert.equal(progress.reuse(file), null);
  assert.equal(fs.existsSync(path.join(dir, 'download-progress.json')), false);
  save(b, statement({ paid: '65.00' }));
  const valid = downloadProgress(dir, files, options);
  for (const file of files) assert.equal(valid.reuse(file), file.filename);
});
test('timestamps, filenames and input order never break an assessment tie', pdfTest, async () => {
  const { dir, archive, save, select, run } = fixture();
  save(a, statement());
  save(b, statement({ paid: '40.00' }));
  select(a);
  await run();
  const before = fs.readFileSync(archive.master);
  for (const names of [
    [a, b],
    [b, a],
  ]) {
    select(...names);
    fs.utimesSync(path.join(dir, names[0]), 100, 100);
    fs.utimesSync(path.join(dir, names[1]), 200, 200);
    const result = await run();
    assert.equal(result.reviewRequired, 1);
    assert.equal(result.updated, 0);
    assert.deepEqual(fs.readFileSync(archive.master), before);
    assert.match(result.parsed.errors.join(' '), /conflicting current assessments/);
  }
  save(b, statement({ paid: '40.00', date: '03/01/2000' }));
  assert.equal((await run(true)).updated, 1);
  assert.equal(loadHistory(archive).length, 1);
  assert.equal((await run()).updated, 1);
  assert.equal((await run()).updated, 0);
  const history = loadHistory(archive);
  assert.equal(history.length, 2);
  assert.equal(history[1].source.sha256, documentHash(path.join(dir, b)));
  assert.equal(history[1].diffs.find((diff) => diff.field === 'paid').from, '80.0');
});
test('a disagreement across folders defers only the affected new claim', pdfTest, async () => {
  const { dir, archive, save, run } = fixture();
  save(a, statement());
  const other = path.join(path.dirname(dir), OTHER);
  fs.mkdirSync(other);
  fs.writeFileSync(
    path.join(other, b),
    syntheticPdf(statement({ ref: OTHER }) + '\n' + statement({ paid: '35.00' })),
  );
  const result = await run();
  assert.equal(result.reviewRequired, 1);
  const rows = snapshot(archive).rows;
  assert.equal(rows.find((r) => r.claim_ref === REF).paid, '');
  assert.equal(rows.find((r) => r.claim_ref === OTHER).paid, '80.0');
});
test('identical PDF bytes share one extraction per run and changed bytes invalidate checksums', () => {
  const { archive, dir, save, select } = fixture();
  save(a, statement());
  save(b, statement());
  select(a, b);
  let count = 0;
  const result = parseRawDir({
    archive,
    extractText: () => {
      count++;
      return statement();
    },
  });
  assert.equal(count, 1);
  assert.equal(result.pending.length, 0);
  fs.writeFileSync(
    path.join(dir, 'current.json'),
    JSON.stringify({
      schemaVersion: 1,
      files: [b],
      hashes: { [b]: documentHash(path.join(dir, b)) },
    }),
  );
  save(b, statement({ paid: '55.00' }));
  assert.ok(parseRawDir({ archive, extractText: () => statement() }).fatalErrors.length);
  assert.throws(() => checkIntegrity(archive), /changed/);
});
test(
  'verified restore preserves revisions, history and workspace without touching another archive',
  pdfTest,
  async () => {
    const { root, archive, save, select, run } = fixture();
    const second = fixture();
    save(a, statement());
    select(a);
    await run();
    save(b, statement({ paid: '62.00' }));
    select(b);
    await run();
    fs.writeFileSync(
      archive.workspace,
      JSON.stringify({ schemaVersion: 1, followUps: {}, savedViews: [] }),
    );
    const original = fs.readFileSync(archive.master);
    const [first, other] = await Promise.all(
      [archive, second.archive].map((item) => execute('status', { dataDir: item.data })),
    );
    assert.equal(first.claimCount, 1);
    assert.equal(other.claimCount, 0);
    assert.throws(() => createBackup(archive.data, archive), /outside/);
    const backup = createBackup(root, archive);
    assert.equal(backup.pdfs, 2);
    assert.equal(verifyBackup(backup.folder).claims, 1);
    assert.equal(snapshot(archive).lastBackup, backup.at);
    assert.throws(() => restoreBackup(backup.folder, root, 'incorrect', archive), /changed/);
    const restored = archivePaths(
      restoreBackup(backup.folder, root, backup.checksum, archive).folder,
    );
    assert.equal(checkIntegrity(restored).checksum, backup.checksum);
    assert.deepEqual(loadHistory(restored), loadHistory(archive));
    assert.deepEqual(fs.readFileSync(restored.workspace), fs.readFileSync(archive.workspace));
    assert.deepEqual(fs.readFileSync(restored.master), original);
    fs.appendFileSync(path.join(backup.folder, 'archive', 'workspace.json'), ' ');
    assert.throws(() => verifyBackup(backup.folder), /verification failed/);
    assert.throws(
      () => restoreBackup(backup.folder, root, backup.checksum, archive),
      /verification failed/,
    );
    assert.deepEqual(fs.readFileSync(archive.master), original);
    assert.equal(fs.existsSync(second.archive.master), false);
  },
);
test('backup refuses redirection through archive links', () => {
  const { root, archive } = fixture();
  const other = fixture().archive;
  fs.symlinkSync(
    other.data,
    path.join(archive.raw, 'redirect'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  assert.throws(() => createBackup(root, archive), /links/);
});
test('bounded refresh revisits old claims while preserving ordinary and pending selections', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({
    claim_ref: 'CL000101' + String(i + 1).padStart(6, '0'),
    status: i < 15 ? CLAIM_STATUS.rejected : CLAIM_STATUS.paid,
  }));
  const all = rows.map((row) => ({ claimId: row.claim_ref }));
  const now = Date.parse('2026-12-12');
  const regular = all.slice(-2);
  const checked = { [REF]: '2026-12-12' };
  const queue = refreshQueue(all, regular, rows, {}, checked, now);
  assert.deepEqual(queue.slice(0, 2), regular);
  assert.equal(queue.length, 10);
  assert.ok(!queue.includes(all[0]));
  assert.ok(queue.includes(all[15]));
  for (const claim of queue) checked[claim.claimId] = '2026-12-12';
  assert.equal(refreshQueue(all, regular, rows, {}, checked, now)[2], all[6]);
  assert.deepEqual(refreshQueue(all, all, rows, {}, checked, now), all);
});
test('10,000 synthetic records retain penny totals, separate currencies and filtered drill-downs', (t) => {
  const { archive } = fixture();
  const rows = Array.from({ length: 10000 }, (_, i) => ({
    ...Object.fromEntries(HEADERS.map((key) => [key, ''])),
    member: 'demo',
    claim_ref: 'CL000101' + String(i + 1).padStart(6, '0'),
    received_date: '2000-01-01',
    provider: 'Clinic ' + (i % 20),
    status: CLAIM_STATUS.partial,
    currency: 'GBP',
    claimed: '0.30',
    paid_currency: i % 2 ? 'GBP' : 'EUR',
    paid: '0.10',
  }));
  fs.mkdirSync(path.dirname(archive.master));
  fs.writeFileSync(archive.master, toCsv(rows, HEADERS));
  const start = performance.now();
  const data = snapshot(archive);
  const filtered = queryClaims(data.rows, { focus: 'difference' }, {}, data.members, [OTHER]);
  const groups = breakdown(data.rows, 'provider', {}, new Set([OTHER]));
  t.diagnostic(
    'Read, filter, sort and group 10,000 rows in ' + Math.round(performance.now() - start) + ' ms',
  );
  assert.equal(groups.length, 20);
  assert.equal(filtered.length, 4999);
  assert.equal(data.totals.GBP.paid, 500);
  assert.equal(data.totals.EUR.paid, 500);
  assert.equal(data.totals.GBP.claimed, 3000);
  assert.equal(shortfall(rows[0]), 0);
  assert.equal(shortfall(rows[1]), 20);
  assert.equal(shortfall({ ...rows[1], status: CLAIM_STATUS.planRate }), 0);
  assert.equal(shortfall({ ...rows[1], paid: '' }), 0);
  assert.equal(fmtMoney(minorUnits('0.10') + minorUnits('0.20')), '0.3');
  assert.equal(fmtMoney(minorUnits('-10.01')), '-10.01');
});
