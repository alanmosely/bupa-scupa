import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright-core';
import {
  syntheticPdf,
  statement,
  convertedStatement,
  REF,
  OTHER,
  approveAssessment,
} from '../test/fixtures.js';

fs.mkdirSync('.cache/smoke', { recursive: true });
const archive = fs.mkdtempSync(path.resolve('.cache/smoke/archive-'));
const invalidArchive = fs.mkdtempSync(path.resolve('.cache/smoke/invalid-archive-'));
fs.writeFileSync(path.join(invalidArchive, 'workspace.json'), '{}');
const screenshots =
  process.env.SCUPA_SCREENSHOT_DIR ||
  fs.mkdtempSync(path.join(os.tmpdir(), 'scupa-import-screens-'));
fs.mkdirSync(screenshots, { recursive: true });
const packaged = process.argv.includes('--packaged');
const executablePath = packaged
  ? path.resolve(process.env.SCUPA_PACKAGE_DIR || 'dist', 'win-unpacked/BUPA SCUPA.exe')
  : undefined;
const app = await electron.launch({
  ...(executablePath ? { executablePath, args: [] } : { args: ['.'] }),
  env: {
    ...process.env,
    SCUPA_DATA_DIR: archive,
    SCUPA_APP_DIR: path.join(archive, 'app-preferences'),
  },
  timeout: 60000,
});
try {
  const page = await app.firstWindow();
  assert.equal(await page.title(), 'BUPA SCUPA');
  assert.match(page.url(), /\/src\/ui\/index\.html$/);
  // Native dialogs are answered only for this synthetic archive.
  await app.evaluate(({ dialog, shell }) => {
    globalThis.reviewAnswer = 0;
    globalThis.openedPdf = '';
    dialog.showMessageBox = async (_window, options) => {
      if (!['Mark as supporting document', 'Confirm Bupa assessment'].includes(options.title))
        throw new Error('Unexpected dialog');
      if (options.defaultId !== 0 || options.cancelId !== 0)
        throw new Error('Review must default to cancellation');
      return { response: globalThis.reviewAnswer, checkboxChecked: false };
    };
    shell.openPath = async (file) => {
      globalThis.openedPdf = file;
      return '';
    };
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (entry) => {
    if (
      ['error', 'warning'].includes(entry.type()) &&
      !/Electron Security Warning/.test(entry.text())
    )
      errors.push(entry.text());
  });
  await page.getByRole('heading', { name: 'Start with your Bupa login' }).waitFor();
  assert.equal(await page.locator('#sync').isEnabled(), true);
  assert.equal(
    await page
      .locator('.brand .logo')
      .evaluate((image) => image.complete && image.naturalWidth > 0),
    true,
    'Clean Sweep header icon loads from local packaged assets',
  );
  assert.equal(await page.locator('#setup-archive-path').textContent(), archive);
  assert.match(await page.locator('#setup').textContent(), /does\s+not encrypt/i);
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  // Simulate a stale dialog result with no worker or sign-in active. Escape
  // must never carry an earlier decision into the next member check.
  await page.locator('#confirmation').evaluate((dialog) => {
    dialog.returnValue = 'accept';
  });
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send('scupa:progress', {
      type: 'confirm',
      displayName: 'Example Person',
      memberId: 'demo',
      claimCount: 1,
    });
  });
  await page.locator('#confirmation').waitFor({ state: 'visible' });
  assert.equal(
    await page.locator('#confirmation').evaluate((dialog) => dialog.returnValue),
    'cancel',
  );
  await page.keyboard.press('Escape');
  await page.locator('#confirmation').waitFor({ state: 'hidden' });
  assert.notEqual(
    await page.locator('#confirmation').evaluate((dialog) => dialog.returnValue),
    'accept',
  );
  await page.getByText('No confirmation is pending.', { exact: true }).waitFor();
  assert.equal(fs.existsSync(path.join(archive, 'household.json')), false);
  await page.locator('#setup summary').click();
  await page.locator('#names').fill('Example Person\nSecond Person');
  await page.locator('#save-setup').click();
  await page.getByText('Household saved.', { exact: false }).waitFor({ state: 'visible' });
  const household = JSON.parse(fs.readFileSync(path.join(archive, 'household.json'), 'utf8'));
  const member = Object.keys(household.members)[0];
  const directory = path.join(archive, 'raw', member, REF);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'statement_1_demo.pdf'), syntheticPdf(statement()));
  await page.locator('.archive-settings summary').click();
  assert.equal(
    await page.getByRole('button', { name: 'Refresh all claims', exact: true }).isEnabled(),
    true,
  );
  await page.locator('#reparse').click();
  await page.getByText('Done. 1 claims added, 0 updated.').waitFor();
  assert.equal(fs.existsSync(path.join(directory, 'document-reviews.json')), false);
  await page.locator('#archive-help').click();
  assert.equal(
    await page.getByRole('button', { name: 'Confirm Bupa assessment', exact: true }).count(),
    0,
  );
  assert.equal(await page.locator('#help-issues > li').count(), 0);
  await page.locator('#close-help').click();
  await page.locator('#activity-heading').click();
  await page.locator('#recent-events button').first().click();
  await page.locator('#timeline summary').first().click();
  const source = page.locator('#timeline-events button').first();
  await source.click();
  await page.waitForFunction(() => !document.querySelector('#timeline-events button').disabled);
  assert.equal(
    await app.evaluate(() => globalThis.openedPdf),
    path.join(directory, 'statement_1_demo.pdf'),
  );
  await page.locator('#close-claim').click();
  await page.locator('#seen-changes').click();
  await page.locator('#seen-changes').waitFor({ state: 'hidden' });
  await page.locator('#activity-heading').click();
  await app.evaluate(() => {
    globalThis.openedPdf = '';
    globalThis.reviewAnswer = 1;
  });
  await page.getByText('Done. 1 claims added, 0 updated.').waitFor();
  await page.waitForFunction(() => document.getElementById('claim-count').textContent === '1');
  assert.equal(await page.locator('#claim-count').textContent(), '1');
  assert.match(await page.locator('#paid-total').textContent(), /80\.00/);
  assert.equal(await page.locator('#changes').isVisible(), true);
  assert.equal(await page.locator('#changes').getAttribute('open'), null);
  await page.locator('#changes-title').click();
  assert.match(await page.locator('#changes-list').textContent(), /Added · Example Person/);
  assert.match(
    await page.locator('#changes-list').textContent(),
    /Claimed £100\.00 · Paid £80\.00/,
  );
  assert.doesNotMatch(await page.locator('#version').textContent(), /Preview/);
  // Cancelling the picker, or choosing the same archive, preserves the current view and report.
  await page.locator('#search').fill('Example Clinic');
  await page.locator('#status').selectOption('partial');
  const changesBeforeFolder = await page.locator('#changes-list').textContent();
  for (const canceled of [true, false]) {
    await app.evaluate(
      ({ dialog }, { canceled, archive }) => {
        dialog.showOpenDialog = async () => ({ canceled, filePaths: canceled ? [] : [archive] });
      },
      { canceled, archive },
    );
    await page.locator('#change-folder').click();
    await page.waitForFunction(() => !document.getElementById('change-folder').disabled);
    assert.equal(await page.locator('#search').inputValue(), 'Example Clinic');
    assert.equal(await page.locator('#status').inputValue(), 'partial');
    assert.equal(await page.locator('#claims tr').count(), 1);
    assert.equal(await page.locator('#changes').isVisible(), true);
    assert.equal(await page.locator('#changes-list').textContent(), changesBeforeFolder);
  }
  const preferences = path.join(archive, 'app-preferences', 'archive-location.json');
  const preferencesBefore = fs.existsSync(preferences) ? fs.readFileSync(preferences) : null;
  const masterBeforeFolder = fs.readFileSync(path.join(archive, 'master', 'claims.csv'));
  await app.evaluate(({ dialog }, invalidArchive) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [invalidArchive] });
  }, invalidArchive);
  await page.locator('#change-folder').click();
  await page.getByText('Invalid workspace.json.', { exact: false }).waitFor();
  await page.waitForFunction(() => !document.getElementById('change-folder').disabled);
  assert.equal(await page.locator('#archive-path').textContent(), archive);
  assert.equal(await page.locator('#search').inputValue(), 'Example Clinic');
  assert.deepEqual(
    fs.existsSync(preferences) ? fs.readFileSync(preferences) : null,
    preferencesBefore,
  );
  // A subsequent write must still target the archive displayed on screen.
  await page.locator('#reparse').click();
  await page.getByText('Done. 0 claims added, 0 updated.').waitFor();
  await page.waitForFunction(() => !document.getElementById('reparse').disabled);
  assert.deepEqual(fs.readFileSync(path.join(archive, 'master', 'claims.csv')), masterBeforeFolder);
  assert.equal(fs.existsSync(path.join(invalidArchive, 'parsed.json')), false);
  await page.locator('#status').selectOption('');
  await page.locator('#search').fill('No matching provider');
  assert.equal(await page.locator('#claims tr').count(), 0);
  await page.locator('#search').fill('Example Clinic');
  assert.equal(await page.locator('#claims tr').count(), 1);
  await page.locator('#status').selectOption('awaiting');
  assert.equal(await page.locator('#claims tr').count(), 0);
  await page.locator('#status').selectOption('');
  const masterBeforeEdit = fs.readFileSync(path.join(archive, 'master', 'claims.csv'));
  await page.locator('#edit-household').click();
  await page.locator('#household-fields input').first().fill('Corrected <b>Example</b>');
  await page.locator('#save-household').click();
  await page.getByText('Household names saved.', { exact: false }).waitFor();
  const corrected = JSON.parse(fs.readFileSync(path.join(archive, 'household.json'), 'utf8'));
  assert.equal(corrected.members[member].displayName, 'Corrected <b>Example</b>');
  assert.equal(corrected.members[member].needsConfirmation, true);
  assert.deepEqual(fs.readFileSync(path.join(archive, 'master', 'claims.csv')), masterBeforeEdit);
  await page.locator('#privacy').click();
  assert.equal(await page.locator('#privacy-path').textContent(), archive);
  await page.locator('#close-privacy').click();
  const child = spawnSync(process.execPath, ['-e', ''], { windowsHide: true });
  fs.writeFileSync(
    path.join(archive, '.scupa-lock'),
    JSON.stringify({ pid: child.pid, startedAt: new Date().toISOString() }),
  );
  fs.writeFileSync(
    path.join(archive, `.scupa-recovery-${child.pid}-00000000-0000-4000-8000-000000000001`),
    '',
  );
  fs.mkdirSync(path.join(archive, '.scupa-recovery'));
  await page.locator('#archive-help').click();
  await page.locator('#recover-lock').click();
  await page.getByText('Interrupted run recovered.', { exact: false }).waitFor();
  assert.equal(fs.existsSync(path.join(archive, '.scupa-lock')), false);
  assert.equal(fs.existsSync(path.join(archive, '.scupa-recovery')), false);
  await page.locator('#close-help').click();
  const convertedDirectory = path.join(archive, 'raw', member, OTHER);
  fs.mkdirSync(convertedDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(convertedDirectory, 'statement_1_converted.pdf'),
    syntheticPdf(convertedStatement({ ref: OTHER })),
  );
  approveAssessment(convertedDirectory, 'statement_1_converted.pdf');
  const reports = path.join(archive, 'reports');
  const savedReports = path.join(archive, 'saved-reports');
  fs.renameSync(reports, savedReports);
  fs.writeFileSync(reports, 'Synthetic obstruction');
  await page.locator('#reparse').click();
  await page.waitForFunction(() => document.getElementById('claim-count').textContent === '2');
  await page.getByText('The change report is pending.', { exact: false }).waitFor();
  const convertedRow = page.locator('#claims tr').filter({ hasText: OTHER });
  assert.equal(await convertedRow.locator('td').nth(2).textContent(), '€100.00');
  assert.equal(await convertedRow.locator('td').nth(3).textContent(), '£64.00');
  assert.equal(await convertedRow.locator('.status-chip').textContent(), 'Partially Paid');
  assert.equal(await page.locator('#paid-total').textContent(), '£144.00');
  const journal = path.join(archive, 'master', 'claims.csv.pending-report.json');
  assert.equal(fs.existsSync(journal), true);
  fs.unlinkSync(reports);
  fs.renameSync(savedReports, reports);
  const existingReports = fs.readdirSync(reports).length;
  await page.locator('#changes-title').click();
  assert.match(
    await page.locator('#changes-list').textContent(),
    /Claimed €100\.00 · Paid £64\.00/,
  );
  await page.locator('#reparse').click();
  await page.getByText('Done. 0 claims added, 0 updated.', { exact: false }).waitFor();
  assert.equal(fs.existsSync(journal), false);
  assert.equal(fs.readdirSync(reports).length, existingReports + 1);
  fs.writeFileSync(
    path.join(directory, 'statement_1_demo.pdf'),
    syntheticPdf(statement({ paid: '100.00', date: '03/01/2000' })),
  );
  fs.writeFileSync(
    path.join(convertedDirectory, 'statement_1_converted.pdf'),
    syntheticPdf(
      convertedStatement({ ref: OTHER })
        .replaceAll('64.00', '72.00')
        .replaceAll('80.00', '90.00')
        .replace('02/01/2000', '03/01/2000'),
    ),
  );
  approveAssessment(directory, 'statement_1_demo.pdf');
  approveAssessment(convertedDirectory, 'statement_1_converted.pdf');
  await page.locator('#reparse').click();
  await page.getByText('Done. 0 claims added, 2 updated.').waitFor();
  await page.waitForFunction(() => !document.getElementById('reparse').disabled);
  await page.locator('#changes-title').click();
  assert.equal(await page.locator('#changes-list > li').count(), 2);
  const changes = await page.locator('#changes-list').textContent();
  assert.match(changes, /Updated · Corrected <b>Example<\/b>/);
  assert.match(changes, /Status: Partially Paid → Paid in Full/);
  assert.match(changes, /Paid: £80\.00 → £100\.00/);
  assert.match(changes, /Paid: £64\.00 → £72\.00/);
  assert.match(changes, /Claimed: €100\.00 → €110\.00/);
  assert.equal(await page.locator('#changes-list b').count(), 0, 'Member names are never HTML');
  await page.screenshot({ path: path.join(screenshots, 'changes.png'), fullPage: true });
  await page.locator('#reparse').click();
  await page.getByText('Done. 0 claims added, 0 updated.').waitFor();
  await page.waitForFunction(() => !document.getElementById('reparse').disabled);
  assert.equal(await page.locator('#changes').isVisible(), false, 'No-op clears previous changes');
  await app.evaluate(() => {
    globalThis.reviewAnswer = 0;
    globalThis.openedPdf = '';
  });
  const scan = path.join(directory, 'statement_2_scan.pdf');
  const scanBytes = syntheticPdf('');
  fs.writeFileSync(scan, scanBytes);
  const reviewFile = path.join(directory, 'document-reviews.json');
  const masterBeforeReview = fs.readFileSync(path.join(archive, 'master', 'claims.csv'));
  await page.locator('#reparse').click();
  await page.getByText('1 claim needs attention.', { exact: false }).waitFor();
  // The completion message precedes the refreshed claim snapshot.
  await page.waitForFunction(() => !document.getElementById('reparse').disabled);
  assert.equal(await page.locator('#claims tr').count(), 2, 'Other claims remain visible');
  await page.locator('#attention-tab').click();
  const pendingRow = page.locator('#claims tr').filter({ hasText: REF });
  assert.match(await pendingRow.textContent(), /Statement needs attention/);
  await page.locator('.archive-settings summary').click();
  await page.screenshot({ path: path.join(screenshots, 'partial-import.png'), fullPage: true });
  await page.locator('.archive-settings summary').click();
  await page.locator('#all-tab').click();
  assert.equal(
    await page.locator('#changes').isVisible(),
    false,
    'Failed parsing shows no changes',
  );
  await page.locator('#error-help').click();
  await page
    .locator('#help-issues > li')
    .filter({ hasText: 'statement_2_scan.pdf' })
    .getByRole('button', { name: 'View PDF', exact: true })
    .click();
  await page
    .getByText('PDF opened. Review every page and check who issued it before classifying it.')
    .waitFor();
  assert.equal(await app.evaluate(() => globalThis.openedPdf), scan);
  await page.getByRole('button', { name: 'Mark as supporting document', exact: true }).click();
  await page.getByText('Review decisions are shown below.', { exact: false }).waitFor();
  assert.equal(
    JSON.parse(fs.readFileSync(reviewFile, 'utf8')).supporting['statement_2_scan.pdf'],
    undefined,
    'Cancelling the review records no decision',
  );
  await app.evaluate(() => {
    globalThis.reviewAnswer = 1;
  });
  await page.getByRole('button', { name: 'Mark as supporting document', exact: true }).click();
  await page.getByRole('button', { name: 'Undo supporting classification', exact: true }).waitFor();
  await page.screenshot({ path: path.join(screenshots, 'document-review.png'), fullPage: true });
  assert.deepEqual(fs.readFileSync(scan), scanBytes);
  assert.deepEqual(fs.readFileSync(path.join(archive, 'master', 'claims.csv')), masterBeforeReview);
  await page.getByRole('button', { name: 'Undo supporting classification', exact: true }).click();
  await page.getByRole('button', { name: 'Mark as supporting document', exact: true }).waitFor();
  assert.deepEqual(JSON.parse(fs.readFileSync(reviewFile, 'utf8')).supporting, {});
  await page.getByRole('button', { name: 'Mark as supporting document', exact: true }).click();
  await page.getByRole('button', { name: 'Undo supporting classification', exact: true }).waitFor();
  await page.locator('#close-help').click();
  await page.locator('#reparse').click();
  await page.getByText('Done. 0 claims added, 0 updated.').waitFor();
  assert.deepEqual(fs.readFileSync(path.join(archive, 'master', 'claims.csv')), masterBeforeReview);
  assert.deepEqual(fs.readFileSync(scan), scanBytes);
  const assessment = path.join(directory, 'statement_1_demo.pdf');
  const assessmentBytes = fs.readFileSync(assessment);
  fs.writeFileSync(assessment, syntheticPdf(statement().replace(/Total payment[^\n]+/, '')));
  await page.locator('#reparse').click();
  await page.getByText('1 claim needs attention.', { exact: false }).waitFor();
  await page.locator('#error-help').click();
  await page.getByText(/\[MISSING_PAYMENT_TOTAL\]/).waitFor();
  assert.match(await page.locator('#help-issues').textContent(), /MISSING_PAYMENT_TOTAL/);
  assert.equal(
    await page.getByRole('button', { name: 'Confirm Bupa assessment', exact: true }).count(),
    0,
  );
  assert.deepEqual(fs.readFileSync(path.join(archive, 'master', 'claims.csv')), masterBeforeReview);
  await page.locator('#close-help').click();
  fs.writeFileSync(assessment, assessmentBytes);
  await page.locator('#reparse').click();
  await page.getByText('Done. 0 claims added, 0 updated.').waitFor();
  await page.screenshot({ path: path.join(screenshots, 'dashboard.png'), fullPage: true });
  if (process.argv.includes('--cancel-parse')) {
    const master = path.join(archive, 'master', 'claims.csv');
    const before = fs.readFileSync(master);
    const filesBeforeCancel = fs.readdirSync(directory).length;
    for (let i = 3; i <= 52; i++)
      fs.writeFileSync(
        path.join(directory, `statement_${i}_revision.pdf`),
        syntheticPdf(statement({ paid: '100.00', date: '03/01/2000' })),
      );
    await page.locator('#reparse').click();
    await page.locator('#cancel').click();
    await page.getByText('cancelled.', { exact: false }).waitFor();
    await page.waitForFunction(() => !document.getElementById('reparse').disabled);
    assert.deepEqual(fs.readFileSync(master), before);
    assert.equal(fs.existsSync(path.join(archive, '.scupa-lock')), false);
    assert.equal(fs.readdirSync(directory).length, filesBeforeCancel + 50);
    console.log(
      'Cancellation during saved-PDF parsing prevents the reassessment merge and preserves every PDF.',
    );
  }
  if (process.argv.includes('--browser')) {
    const master = path.join(archive, 'master', 'claims.csv');
    const before = fs.readFileSync(master);
    for (const button of ['#sync', '#full-sync']) {
      await page.locator(button).click();
      await page
        .getByText(
          button === '#sync'
            ? 'Sign in to Bupa in the browser window, including MFA. Keep it open.'
            : 'Full refresh: sign in to Bupa, including MFA. All available claims will be checked. Keep the browser open.',
        )
        .waitFor();
      assert.equal(await page.locator('#full-sync').isEnabled(), false);
      await page.locator('#cancel').click();
      await page.getByText('Sync cancelled.', { exact: false }).waitFor();
      await page.waitForFunction(() => !document.getElementById('sync').disabled);
      assert.equal(fs.existsSync(path.join(archive, '.scupa-lock')), false);
      assert.deepEqual(fs.readFileSync(master), before);
      assert.equal(await page.locator('#claim-count').textContent(), '2');
    }
    console.log(
      'Incremental sync and full refresh opened the browser and cancelled safely before login. Master unchanged.',
    );
  }
  assert.deepEqual(errors, []);
  console.log(
    'Desktop smoke passed: setup, offline bundled PDF parsing, added and reassessed claim summaries, document review and undo, separate claim/payment currencies, totals, search, filters, renderer isolation. ' +
      (packaged ? 'Packaged executable.' : 'Development executable.'),
  );
  console.log('Import UX screenshots: ' + screenshots);
} catch (error) {
  const page = await app.firstWindow();
  console.error(
    'Desktop state:',
    await page.locator('#message, #progress-detail').allTextContents(),
  );
  throw error;
} finally {
  await app.close();
}

// An invalid startup snapshot leaves archive selection available and operations disabled.
const recoveryApp = await electron.launch({
  ...(executablePath ? { executablePath, args: [] } : { args: ['.'] }),
  env: {
    ...process.env,
    SCUPA_DATA_DIR: invalidArchive,
    SCUPA_APP_DIR: path.join(invalidArchive, 'app-preferences'),
  },
  timeout: 60000,
});
try {
  const page = await recoveryApp.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.getByText('Invalid workspace.json.', { exact: false }).waitFor();
  await page.waitForFunction(() => !document.getElementById('choose-folder').disabled);
  for (const id of ['sync', 'save-setup', 'reparse'])
    assert.equal(await page.locator('#' + id).isDisabled(), true);
  // A repaired current folder can be retried without switching elsewhere first.
  fs.writeFileSync(
    path.join(invalidArchive, 'workspace.json'),
    JSON.stringify({
      schemaVersion: 1,
      followUps: {},
      savedViews: [],
    }),
  );
  await recoveryApp.evaluate(({ dialog }, invalidArchive) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [invalidArchive] });
  }, invalidArchive);
  await page.locator('#choose-folder').click();
  await page.waitForFunction(() => !document.getElementById('sync').disabled);
  assert.equal(await page.locator('#setup-archive-path').textContent(), invalidArchive);
  assert.equal(await page.locator('#message').isVisible(), false);
  await page.locator('#setup summary').click();
  await page.locator('#names').fill('Unsaved Example');
  await recoveryApp.evaluate(({ dialog }, archive) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [archive] });
  }, archive);
  await page.locator('#choose-folder').click();
  await page.waitForFunction(
    (archive) =>
      document.getElementById('archive-path').textContent === archive &&
      !document.getElementById('sync').disabled,
    archive,
  );
  assert.equal(await page.locator('#message').isVisible(), false);
  assert.equal(await page.locator('#claim-count').textContent(), '2');
  assert.equal(await page.locator('#names').inputValue(), '');
  assert.equal(
    JSON.parse(
      fs.readFileSync(
        path.join(invalidArchive, 'app-preferences', 'archive-location.json'),
        'utf8',
      ),
    ).dataDir,
    archive,
  );
  assert.deepEqual(errors, []);
  console.log(
    'Archive selection regressions passed: cancelled and unchanged selections preserve the view, failed switches preserve the active archive and preferences, and startup errors allow recovery.',
  );
} finally {
  await recoveryApp.close();
}

const agentApp = await electron.launch({
  ...(executablePath ? { executablePath } : {}),
  args: [
    ...(executablePath ? [] : ['.']),
    '--agent',
    'sync',
    '--data-dir',
    archive,
    '--output',
    path.join(path.dirname(archive), path.basename(archive) + '-agent.json'),
  ],
  env: { ...process.env, SCUPA_APP_DIR: path.join(archive, 'agent-preferences') },
});
try {
  const page = await agentApp.firstWindow();
  await page.waitForFunction(() => !!window.scupa);
  for (const classification of ['assessment', 'supporting', null]) {
    const result = await page.evaluate(
      (classification) =>
        window.scupa.call('review-document', {
          file: 'not-an-authorised-document',
          sha256: '',
          classification,
        }),
      classification,
    );
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'HUMAN_ACTION_REQUIRED');
  }
  console.log('Agent-mode desktop cannot grant or undo document classifications. No sync started.');
} finally {
  await agentApp.close();
}
