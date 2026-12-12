// Synthetic portal only. Routes block all real network access.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { REF, OTHER, syntheticPdf, approveAssessment, statement } from '../test/fixtures.js';
import { CLAIM_STATUS } from '../src/core/model.js';
fs.mkdirSync('.cache/portal-tests', { recursive: true });
process.env.SCUPA_DATA_DIR = fs.mkdtempSync(path.resolve('.cache/portal-tests/archive-'));
process.env.SCUPA_PDFTOTEXT = path.resolve('vendor/xpdf/pdftotext.exe');
const { launchInstalledBrowser } = await import('../src/core/browser.js');
const { saveConfig, loadConfig, RAW, REPORTS } = await import('../src/core/util.js');
const { currentClaimFiles } = await import('../src/core/documents.js');
const { fetchHousehold, portalList } = await import('../src/core/portal.js');
const { MASTER } = await import('../src/core/util.js');
saveConfig({
  ...loadConfig(),
  members: {
    test_member: { displayName: 'Example Person', self: true },
    other_member: { displayName: 'Second Person' },
    empty_member: { displayName: 'Third Person' },
  },
});
let context;
let listResponse;
let maintenanceStatus;
let detailsResponse;
let statementPending = false;
let downloadStatements = false;
let downloadFailure = false;
let failOtherMember = false;
let invalidDirectBody = false;
let burst = false;
let detailsRequests = 0;
let rateLimitAt = 0;
let paid = '80.00';
const downloads = [];
const browserDownloads = [];
function pendingStatement(reference) {
  return [
    '<div>Claim reference: ' + reference + '</div>',
    '<p>Your claim has been accepted for payment.</p>',
    '<h2>Claim documents</h2>',
    '<h3>Invoice / Claim form</h3><p>Unavailable</p>',
    '<h2>Your claim statement will be available to view here soon.</h2>',
    '<p>Please check back later.</p>',
  ].join('');
}
async function launchBrowser(options) {
  const browser = await launchInstalledBrowser(options);
  const makeContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    context = await makeContext(options);
    // Browser routes do not intercept APIRequestContext downloads.
    context.request.get = async (href) => {
      const url = new URL(href);
      assert.equal(url.origin, 'https://membersworld.bupaglobal.com');
      assert.equal(url.pathname, '/api/sitecore/Plan/DownloadFile');
      const ref = url.searchParams.get('fileId');
      const failed = ref === 'fail' || (failOtherMember && ref === OTHER);
      assert.ok(failed || [REF, OTHER].includes(ref));
      downloads.push(ref);
      return {
        ok: () => !failed,
        status: () => (failed ? 403 : 200),
        url: () => href,
        headers: () => ({ 'content-type': 'application/pdf' }),
        body: async () =>
          invalidDirectBody && ref === REF
            ? Buffer.from(
                '<html><form><input name="token" value="private-test-token"></form></html>',
              )
            : syntheticPdf(statement({ ref, paid })),
        dispose: async () => {},
      };
    };
    let selected = 'test_member';
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://membersworld.bupaglobal.com') {
        await route.abort();
        return;
      }
      let html;
      if (maintenanceStatus) {
        await route.fulfill({
          status: maintenanceStatus,
          contentType: 'text/html',
          body: '<h1>We&#39;re updating <span>MembersWorld</span>.</h1>',
        });
        return;
      }
      if (url.pathname.endsWith('DownloadFile')) {
        const ref = url.searchParams.get('fileId');
        assert.ok([REF, OTHER].includes(ref));
        browserDownloads.push(ref);
        await route.fulfill({
          status: 200,
          contentType: 'application/pdf',
          body: syntheticPdf(statement({ ref, paid })),
        });
        return;
      }
      if (url.pathname.endsWith('GetAllClaimsActivity')) {
        const refs =
          selected === 'test_member' && burst
            ? [
                REF,
                ...Array.from(
                  { length: 99 },
                  (_, i) => `CL000101${String(i + 100).padStart(6, '0')}`,
                ),
              ]
            : [selected === 'test_member' ? REF : OTHER];
        html =
          listResponse ??
          (selected === 'empty_member'
            ? '<div>No claims</div>'
            : refs
                .map(
                  (ref) =>
                    `<div class="claims-data" id="${ref}" onclick="show('01/01/2000')"></div>`,
                )
                .join(''));
      } else if (url.pathname.endsWith('GetClaimDetails')) {
        detailsRequests++;
        if (detailsRequests === rateLimitAt) {
          await route.fulfill({
            status: 429,
            headers: { 'Retry-After': '1' },
            body: 'Temporary rate limit',
          });
          return;
        }
        const ref = url.searchParams.get('claimId');
        if (statementPending && ref === REF) html = pendingStatement(ref);
        else
          html = downloadStatements
            ? `<a href="/api/sitecore/Plan/DownloadFile?fileId=${url.searchParams.get('claimId')}" data-analytics-link="bupa-statement">Benefit statement</a>` +
              (downloadFailure
                ? '<a href="/api/sitecore/Plan/DownloadFile?fileId=fail" data-analytics-link="bupa-statement">Second statement</a>'
                : '')
            : (detailsResponse ?? '<div>Claim details: no attachments</div>');
      } else {
        if (url.pathname === '/member/second') selected = 'other_member';
        if (url.pathname === '/member/empty') selected = 'empty_member';
        html =
          '<a href="/logout">Log out</a><a href="/plan">Manage Your Plan</a><a href="/plan/dependants">Dependants overview</a><a href="/member/first">Example Person</a><a href="/member/second">Second Person</a><a href="/member/empty">Third Person</a><a href="/my-claims">View all claims</a>';
      }
      await route.fulfill({ status: 200, contentType: 'text/html', body: html });
    });
    return context;
  };
  return browser;
}
const { reparse } = await import('../src/core/service.js');
const directory = path.join(RAW, 'test_member', REF);
const currentFile = path.join(directory, 'current.json');
for (maintenanceStatus of [200, 503]) {
  await assert.rejects(
    fetchHousehold({
      launchBrowser,
      confirmMember: async () => assert.fail('Maintenance must stop before confirmation'),
      emit: ({ message }) => assert.doesNotMatch(message, /Waiting/),
    }),
    { code: 'BUPA_MAINTENANCE', retryable: false },
  );
  assert.equal(fs.existsSync(MASTER), false);
}
maintenanceStatus = undefined;
downloadStatements = true;
downloadFailure = true;
await assert.rejects(
  () => fetchHousehold({ launchBrowser, fullRefresh: true, confirmMember: async () => true }),
  /HTTP 403/,
);
const firstPdf = 'statement_1_Benefit_statement.pdf';
assert.equal(fs.existsSync(path.join(directory, firstPdf)), true);
assert.deepEqual(currentClaimFiles(directory), []);
downloadStatements = false;
downloadFailure = false;
statementPending = true;
const confirmations = [];
const fetched = await fetchHousehold({
  launchBrowser,
  confirmMember: async (member) => {
    confirmations.push(member.memberId);
    return true;
  },
});
statementPending = false;
const awaiting = reparse({ dryRun: true }).changes.added.find((row) => row.claim_ref === REF);
assert.equal(awaiting?.status, CLAIM_STATUS.awaiting);
assert.equal(awaiting?.claimed, '');
assert.equal(awaiting?.paid, '');
assert.equal(fs.existsSync(path.join(directory, firstPdf)), true);
assert.deepEqual(confirmations, ['test_member', 'other_member', 'empty_member']);
assert.equal(fetched.length, 3);
assert.equal(fetched[2].claims, 0);
assert.equal(fs.existsSync(path.join(RAW, 'test_member', REF)), true);
assert.equal(fs.existsSync(path.join(RAW, 'other_member', OTHER)), true);
assert.equal(fs.existsSync(MASTER), false);
await assert.rejects(
  () => fetchHousehold({ launchBrowser }),
  (e) => e.code === 'HUMAN_ACTION_REQUIRED',
);
const controller = new AbortController();
await assert.rejects(
  () =>
    fetchHousehold({
      launchBrowser,
      signal: controller.signal,
      confirmMember: async () => {
        controller.abort();
        return false;
      },
    }),
  (e) => e.code === 'CANCELLED',
);
const manifest = path.join(RAW, 'test_member', 'manifest.json');
const manifestBefore = fs.readFileSync(manifest);
for (const html of [
  '<h1>Service temporarily unavailable</h1>',
  '',
  '<div>No documents could be loaded due to an error</div>',
  '<div>Claim reference: ' + OTHER + '</div><p>No documents</p>',
  '<div>Claim reference: ' +
    OTHER +
    '</div><a href="/api/sitecore/Plan/DownloadFile?fileId=wrong">PDF</a>',
  '<a href="/api/sitecore/Plan/DownloadFile?fileId=same" data-analytics-link="claim-form">Claim</a>' +
    '<a href="/api/sitecore/Plan/DownloadFile?fileId=same" data-analytics-link="bupa-statement">Statement</a>',
  pendingStatement(OTHER),
  pendingStatement(REF).replace(
    '<p>Please check back later.</p>',
    '<p>Documents could not be loaded.</p>',
  ),
]) {
  detailsResponse = html;
  await assert.rejects(
    () => fetchHousehold({ launchBrowser, confirmMember: async () => true }),
    /unfamiliar claim details/,
  );
  assert.equal(fs.existsSync(MASTER), false);
  assert.deepEqual(fs.readFileSync(manifest), manifestBefore);
}
detailsResponse = undefined;
const selectionBefore = fs.readFileSync(currentFile);
const corruptSelection = JSON.stringify({ schemaVersion: 1, files: ['missing.pdf'] });
fs.writeFileSync(currentFile, corruptSelection);
downloadStatements = true;
downloads.length = 0;
await assert.rejects(
  () => fetchHousehold({ launchBrowser, fullRefresh: true, confirmMember: async () => true }),
  { code: 'PARSE_FAILED' },
);
assert.equal(fs.readFileSync(currentFile, 'utf8'), corruptSelection);
assert.equal(fs.existsSync(MASTER), false);
assert.deepEqual(downloads, []);
fs.writeFileSync(currentFile, selectionBefore);
downloadStatements = false;
const { mergeRecords } = await import('../src/core/merge.js');
const { parseStatementText } = await import('../src/core/parse.js');
mergeRecords([
  ...parseStatementText(statement(), 'test_member'),
  ...parseStatementText(statement({ ref: OTHER }), 'other_member'),
]);
const cfg = loadConfig();
cfg.members.test_member.needsConfirmation = true;
saveConfig(cfg);
const reconfirmed = [];
await fetchHousehold({
  launchBrowser,
  confirmMember: async (member) => {
    reconfirmed.push(member.memberId);
    return true;
  },
});
assert.deepEqual(reconfirmed, ['test_member', 'empty_member']);
assert.equal(loadConfig().members.test_member.needsConfirmation, undefined);
downloadStatements = true;
const { loadMaster } = await import('../src/core/merge.js');
const originalFiles = [];
for (const payment of ['80.00', '100.00', '80.00']) {
  paid = payment;
  downloads.length = 0;
  const refreshed = await fetchHousehold({
    launchBrowser,
    fullRefresh: true,
    confirmMember: async () => true,
  });
  assert.deepEqual(
    refreshed.map((member) => member.claims),
    [1, 1, 0],
  );
  assert.deepEqual(downloads, [REF, OTHER]);
  originalFiles.push(JSON.parse(fs.readFileSync(currentFile, 'utf8')).files[0]);
  for (const member of ['test_member', 'other_member']) {
    const memberDir = path.join(RAW, member);
    for (const claim of fs.readdirSync(memberDir)) {
      const claimDir = path.join(memberDir, claim);
      if (!fs.statSync(claimDir).isDirectory()) continue;
      for (const file of JSON.parse(fs.readFileSync(path.join(claimDir, 'current.json'), 'utf8'))
        .files)
        approveAssessment(claimDir, file);
    }
  }
  reparse();
  assert.equal(loadMaster().find((row) => row.claim_ref === REF).paid, Number(payment).toFixed(1));
  assert.equal(reparse().updated, 0);
}
assert.equal(originalFiles[0], originalFiles[2]);
assert.notEqual(originalFiles[0], originalFiles[1]);
assert.equal(fs.readdirSync(directory).filter((file) => file.endsWith('.pdf')).length, 2);

// Exercise a real browser fetch when the direct transport returns an HTML body
// mislabeled as a PDF. Only the validated fallback may enter the archive.
invalidDirectBody = true;
await fetchHousehold({ launchBrowser, fullRefresh: true, confirmMember: async () => true });
invalidDirectBody = false;
assert.deepEqual(browserDownloads, [REF]);
assert.equal(JSON.parse(fs.readFileSync(currentFile, 'utf8')).files[0], originalFiles[0]);
assert.equal(fs.readdirSync(directory).filter((file) => file.endsWith('.pdf')).length, 2);
const diagnostics = fs.readFileSync(path.join(REPORTS, 'download-errors.jsonl'), 'utf8');
assert.doesNotMatch(diagnostics, /private-test-token|<html|<form|fileId/);
const diagnostic = JSON.parse(diagnostics.trim());
assert.equal(diagnostic.format, 'html');
assert.equal(diagnostic.status, 200);
assert.equal(diagnostic.pdfHeader, false);

const currentBefore = fs.readFileSync(currentFile);
const masterBefore = fs.readFileSync(MASTER);
statementPending = true;
downloads.length = 0;
await fetchHousehold({ launchBrowser, fullRefresh: true, confirmMember: async () => true });
statementPending = false;
assert.deepEqual(downloads, [OTHER]);
assert.deepEqual(fs.readFileSync(currentFile), currentBefore);
assert.equal(reparse().updated, 0);
assert.deepEqual(fs.readFileSync(MASTER), masterBefore);

downloadFailure = true;
paid = '90.00';
await assert.rejects(
  () => fetchHousehold({ launchBrowser, fullRefresh: true, confirmMember: async () => true }),
  /HTTP 403/,
);
assert.deepEqual(fs.readFileSync(currentFile), currentBefore);
assert.deepEqual(fs.readFileSync(MASTER), masterBefore);
assert.equal(reparse().updated, 0);
assert.deepEqual(fs.readFileSync(MASTER), masterBefore);
assert.equal(fs.readdirSync(directory).filter((file) => file.endsWith('.pdf')).length, 3);
downloadStatements = false;
downloadFailure = false;

// Interrupt after the holder's complete download. A normal retry must still
// verify all profiles and attachment lists but only fetch the missing PDF.
downloadStatements = true;
failOtherMember = true;
downloads.length = 0;
const resumeMaster = MASTER + '.resume-test';
fs.renameSync(MASTER, resumeMaster);
await assert.rejects(
  () => fetchHousehold({ launchBrowser, fullRefresh: true, confirmMember: async () => true }),
  /HTTP 403/,
);
assert.deepEqual(downloads, [REF, OTHER]);
assert.equal(fs.existsSync(MASTER), false);
failOtherMember = false;
downloads.length = 0;
detailsRequests = 0;
const resumedProgress = [];
await fetchHousehold({
  launchBrowser,
  confirmMember: async () => true,
  emit: (event) => resumedProgress.push(event),
});
assert.deepEqual(downloads, [OTHER], 'Completed PDFs are not downloaded again after failure');
assert.equal(detailsRequests, 2, 'Fresh attachment lists are checked for both members');
assert.ok(resumedProgress.some((event) => /resuming/.test(event.message)));
assert.equal(fs.existsSync(MASTER), false);
fs.renameSync(resumeMaster, MASTER);
assert.deepEqual(fs.readFileSync(MASTER), masterBefore);
downloadStatements = false;

// A long first import must recover from a rate limit on its 100th request.
burst = true;
detailsRequests = 0;
rateLimitAt = 100;
const progress = [];
const largeImport = await fetchHousehold({
  launchBrowser,
  fullRefresh: true,
  confirmMember: async () => true,
  emit: (event) => progress.push(event),
});
assert.deepEqual(
  largeImport.map((member) => member.claims),
  [100, 1, 0],
);
assert.equal(detailsRequests, 102, 'Only the rate-limited request is repeated');
assert.ok(progress.some((event) => /limiting requests/.test(event.message)));
assert.equal(JSON.parse(fs.readFileSync(manifest, 'utf8')).claims.length, 100);
assert.deepEqual(fs.readFileSync(MASTER), masterBefore);
burst = false;
rateLimitAt = 0;

const browser = await launchBrowser({ headless: false });
try {
  const page = await (await browser.newContext()).newPage();
  await page.goto('https://membersworld.bupaglobal.com/my-claims');
  const claimRow =
    '<div class="claims-data" id="' + REF + '" onclick="show(\'01/01/2000\')"></div>';
  listResponse = claimRow + claimRow;
  assert.equal((await portalList(page)).length, 1);
  listResponse = claimRow + claimRow.replace('01/01/2000', '02/01/2000');
  await assert.rejects(() => portalList(page), /conflicting received dates/);
  for (const html of [
    '<h1>Claims activity temporarily unavailable</h1>',
    '<div>claims-data failed to load</div>',
    '<div>No claims could be loaded due to an error</div>',
  ]) {
    listResponse = html;
    await assert.rejects(() => portalList(page), /unfamiliar claims page/);
  }
  for (const html of ['<div>No claims</div>', '']) {
    listResponse = html;
    assert.deepEqual(await portalList(page), []);
  }
  await page.goto('https://membersworld.bupaglobal.com/plan');
  await assert.rejects(() => portalList(page), /unfamiliar claims page/);
} finally {
  listResponse = undefined;
  await browser.close();
}
console.log(
  'Synthetic portal smoke passed: maintenance, member checks, zero claims, pending statements, full refresh, PDF revisions, validated browser download fallback, private diagnostics, failed download preservation, interrupted-download resume, 100-claim rate limits, cancellation, and refusal of unfamiliar responses. No real Bupa requests.',
);
