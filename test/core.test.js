import { spawnSync } from 'node:child_process';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  REF,
  OTHER,
  statement,
  convertedStatement,
  syntheticPdf,
  approveAssessment,
} from './fixtures.js';
fs.mkdirSync('.cache/tests', { recursive: true });
process.env.SCUPA_DATA_DIR = fs.mkdtempSync(path.resolve('.cache/tests/core-'));
const util = await import('../src/core/util.js');
const { parseStatementText, parseRawDir, pdfToText } = await import('../src/core/parse.js');
const { mergeRecords, loadMaster } = await import('../src/core/merge.js');
const {
  archivePdf,
  validatePdf,
  verifyMemberRefs,
  retry,
  resolveNavigationHref,
  validatePortalResponse,
  describeDownload,
} = await import('../src/core/safety.js');
const {
  setup,
  acquireLock,
  spreadsheetCsv,
  exportCsv,
  reparse,
  updateHousehold,
  inspectLock,
  recoverLock,
  archiveHelp,
} = await import('../src/core/service.js');
const { parseCsv, toCsv } = await import('../src/core/csv.js');
const { queryClaims, emptyFollowUp } = await import('../src/core/claims.js');
const { uniqueMemberHref, selectClaims, downloadPdf, fetchHousehold } =
  await import('../src/core/portal.js');
const { downloadProgress } = await import('../src/core/download-progress.js');
const { currentClaimFiles } = await import('../src/core/documents.js');
const pdfAvailable = fs.existsSync('vendor/xpdf/pdftotext.exe');
if (process.env.SCUPA_REQUIRE_PDF_TESTS === '1')
  assert.ok(
    pdfAvailable,
    'Provision the bundled PDF reader before the required extraction and cancellation tests.',
  );
let counter = 0;
const folder = () => {
  const p = path.join(util.DATA, 'case-' + ++counter);
  fs.mkdirSync(p);
  return p;
};
const opts = () => {
  const p = folder();
  return { masterPath: path.join(p, 'claims.csv'), reportsDir: path.join(p, 'reports') };
};
const record = (options) => parseStatementText(statement(options), 'test_member')[0];
test('download checkpoints resume individual validated PDFs and detect source or byte changes', () => {
  const directory = folder();
  const file = {
    href: 'https://membersworld.bupaglobal.com/api/sitecore/Plan/DownloadFile?fileId=one',
    filename: 'statement_1_Benefit.pdf',
  };
  const second = {
    ...file,
    href: file.href.replace('one', 'two'),
    filename: 'statement_2_Benefit.pdf',
  };
  const body = syntheticPdf(statement());
  fs.writeFileSync(path.join(directory, file.filename), body);
  const progress = downloadProgress(directory, [file, second]);
  progress.save(file, file.filename);
  const resumed = downloadProgress(directory, [file, second]);
  assert.equal(resumed.reuse(file), file.filename);
  for (const href of [
    file.href.replace('membersworld.bupaglobal.com', 'example.invalid'),
    file.href.replace('DownloadFile?', 'DownloadFileOther?'),
    file.href + '&FileId=two',
    file.href + '&fileId=two',
    file.href.replace('fileId=one', 'fileId=%20'),
  ])
    assert.throws(
      () => downloadProgress(directory, [{ ...file, href }]),
      /Unexpected document link/,
    );
  assert.equal(resumed.reuse(second), null, 'An unfinished document is retried');
  assert.equal(
    resumed.reuse({ ...file, href: second.href }),
    null,
    'Changed attachment IDs are downloaded',
  );
  const text = fs.readFileSync(path.join(directory, 'download-progress.json'), 'utf8');
  assert.doesNotMatch(text, /https:|fileId|membersworld/);
  fs.writeFileSync(path.join(directory, file.filename), syntheticPdf(statement({ paid: '90.00' })));
  assert.equal(
    downloadProgress(directory, [file]).reuse(file),
    null,
    'Changed valid PDF bytes are refused',
  );
  fs.writeFileSync(path.join(directory, file.filename), body);
  fs.unlinkSync(path.join(directory, file.filename));
  assert.equal(downloadProgress(directory, [file]).reuse(file), null, 'Missing PDFs are retried');
});

test('a checkpoint cannot substitute a different attachment or contain competing revisions', () => {
  const directory = folder();
  const first = {
    href: 'https://membersworld.bupaglobal.com/api/sitecore/Plan/DownloadFile?fileId=first',
    filename: 'statement_1_Benefit.pdf',
  };
  const second = {
    href: first.href.replace('first', 'second'),
    filename: 'supporting_1_Invoice.pdf',
  };
  const files = [first, second];
  const progress = downloadProgress(directory, files);
  for (const file of files) {
    fs.writeFileSync(path.join(directory, file.filename), syntheticPdf(statement()));
    progress.save(file, file.filename);
  }
  assert.throws(() => progress.save(first, second.filename), /filename/);
  const checkpoint = path.join(directory, 'download-progress.json');
  const saved = JSON.parse(fs.readFileSync(checkpoint, 'utf8'));
  const [a, b] = saved.files;
  for (const entries of [
    [{ ...a, file: b.file }, b],
    [a, b, a],
  ]) {
    fs.writeFileSync(checkpoint, JSON.stringify({ ...saved, files: entries }));
    const resumed = downloadProgress(directory, files);
    assert.equal(resumed.reuse(first), null);
    assert.equal(resumed.reuse(second), second.filename);
  }
});

test('successful sync, expiry and full refresh invalidate download checkpoints', () => {
  const directory = folder();
  const file = {
    href: 'https://membersworld.bupaglobal.com/api/sitecore/Plan/DownloadFile?fileId=one',
    filename: 'statement_1_Benefit.pdf',
  };
  fs.writeFileSync(path.join(directory, file.filename), syntheticPdf(statement()));
  downloadProgress(directory, [file]).save(file, file.filename);
  const now = Date.now() + 1000;
  assert.equal(
    downloadProgress(directory, [file], { lastSync: new Date(now).toISOString(), now }).reuse(file),
    null,
  );
  assert.equal(downloadProgress(directory, [file], { now: now + 25 * 3600000 }).reuse(file), null);
  assert.equal(downloadProgress(directory, [file], { lastSync: 'invalid' }).reuse(file), null);
  assert.equal(downloadProgress(directory, [file], { fullRefresh: true }).reuse(file), null);
  assert.equal(
    downloadProgress(directory, [file]).reuse(file),
    null,
    'A failed full refresh cannot revive its old checkpoint',
  );
});

test('legacy resume requires a recent complete current selection and keeps revision filenames', () => {
  const directory = folder();
  const file = {
    href: 'https://membersworld.bupaglobal.com/api/sitecore/Plan/DownloadFile?fileId=one',
    filename: 'statement_1_Benefit.pdf',
  };
  const revision = file.filename.slice(0, -4) + '__revision_' + 'a'.repeat(32) + '.pdf';
  fs.writeFileSync(path.join(directory, revision), syntheticPdf(statement()));
  const current = path.join(directory, 'current.json');
  fs.writeFileSync(current, JSON.stringify({ schemaVersion: 1, files: [revision] }));
  const now = Date.parse('2000-01-02T00:00:00Z');
  const completedAt = new Date(now - 60000);
  fs.utimesSync(current, completedAt, completedAt);
  const extra = { ...file, filename: 'statement_2_Benefit.pdf' };
  assert.equal(
    downloadProgress(directory, [file, extra], { now }).reuse(file),
    null,
    'Partial selections cannot be adopted',
  );
  assert.equal(
    downloadProgress(directory, [file], {
      now,
      lastSync: new Date(now + 1000).toISOString(),
    }).reuse(file),
    null,
  );
  assert.equal(downloadProgress(directory, [file], { now }).reuse(file), revision);
  assert.deepEqual(JSON.parse(fs.readFileSync(current, 'utf8')).files, [revision]);
});
beforeEach(() =>
  util.saveConfig({
    ...util.loadConfig(),
    members: {
      test_member: { displayName: 'Example Person', self: true },
      other_member: { displayName: 'Second Person' },
    },
    watchlist: [],
  }),
);

test('authoritative totals and partial payment', () => {
  const r = record();
  assert.equal(r.claimed, '100.0');
  assert.equal(r.paid, '80.0');
  assert.equal(r.status, 'Partially Paid');
  assert.equal(r.payment_date, '2000-01-02');
});

test('labelled tax/discount columns use the final invoice amount without hiding genuine shortfalls', () => {
  const table = (gross, net, paid = net) =>
    statement({ claimed: gross, paid }).replace(
      `01/01/2000    Specialist consultation    £${gross}    £${paid}`,
      `Amount excl.\nTreatment date    Benefit or deduction    tax/discount    Amount (GBP)\n(GBP)\n01/01/2000    Specialist consultation    ${gross}    ${net}`,
    );
  for (const [gross, net] of [
    ['125.00', '76.00'],
    ['60.00', '35.00'],
    ['40.26', '42.32'],
  ]) {
    const r = parseStatementText(table(gross, net), 'test_member')[0];
    assert.deepEqual(r.errors, []);
    assert.equal(Number(r.claimed), Number(net));
    assert.equal(r.status, 'Paid in Full');
    assert.match(r.notes, /before tax\/discount/);
  }
  const partial = parseStatementText(table('125.00', '110.00', '90.00'), 'test_member')[0];
  for (const heading of [
    'Amount   excl.\nTreatment date    Benefit or deduction    tax/discount',
    'Treatment date    Benefit or deduction    Amount excl. tax / discount',
  ]) {
    const padded = table('125.00', '76.00').replace(
      'Amount excl.\nTreatment date    Benefit or deduction    tax/discount',
      heading,
    );
    const [r] = parseStatementText(padded, 'test_member');
    assert.deepEqual(r.errors, []);
    assert.equal(r.claimed, '76.0');
    assert.equal(r.status, 'Paid in Full');
    assert.match(r.notes, /before tax\/discount GBP 125\.0/);
  }
  assert.equal(partial.claimed, '110.0');
  assert.equal(partial.paid, '90.0');
  assert.equal(partial.status, 'Partially Paid');
  assert.ok(
    parseStatementText(
      table('125.00', '110.00').replace('125.00    110.00', '110.00'),
      'test_member',
    )[0].errors.length,
  );
  assert.equal(record().status, 'Partially Paid', 'Unlabelled columns cannot prove a discount');
});

test('distinct invoice blocks retain their own totals and exclude already assessed duplicates from a new shortfall', () => {
  const original = statement({ claimed: '200.00', paid: '200.00' });
  const duplicate = `\nFor treatment at Example Clinic (provider invoice DEMO-2)\n01/01/2000    Non Payable Item    £50.00\nWe won't pay this cost because we've\nreviewed it before.\nTotal payment made to you    £0.00`;
  const r = parseStatementText(original + duplicate, 'test_member')[0];
  assert.deepEqual(r.errors, []);
  assert.equal(r.paid, '200.0');
  assert.equal(r.claimed, '200.0');
  assert.equal(r.status, 'Paid in Full');
  assert.equal(r.invoice, 'DEMO-1; DEMO-2');
  assert.match(r.notes, /DEMO-2: Duplicate/);
  const allDuplicate = parseStatementText(
    original
      .replace(/£200.00/g, '£50.00')
      .replace(
        'Total payment made to you    £50.00',
        "We won't pay this cost because we've reviewed it before.\nTotal payment made to you    £0.00",
      ) + duplicate,
    'test_member',
  )[0];
  assert.deepEqual(allDuplicate.errors, []);
  assert.equal(allDuplicate.paid, '0.0');
  assert.equal(allDuplicate.claimed, '100.0');
  assert.match(allDuplicate.status, /^Duplicate/);
  for (const bad of [
    duplicate.replace('DEMO-2', 'DEMO-1'),
    duplicate.replace('to you', 'to your healthcare provider'),
    duplicate.replace(/Total payment[^\n]+/, ''),
    duplicate.replaceAll('£', '€'),
    '\nTotal payment made to you    £50.00',
  ])
    assert.ok(parseStatementText(original + bad, 'test_member')[0].errors.length, bad);
  const rejected = duplicate.replace(
    "We won't pay this cost because we've\nreviewed it before.",
    'We cannot pay because a referral is missing.',
  );
  assert.equal(parseStatementText(original + rejected, 'test_member')[0].status, 'Partially Paid');
  const cancelled = original
    .replaceAll('£200.00', '£50.00')
    .replace(
      'Total payment made to you    £50.00',
      'Please be advised that your claim has been cancelled / rejected as per your request.\nTotal payment made to you    £0.00',
    );
  const zero = parseStatementText(cancelled + duplicate, 'test_member')[0];
  assert.equal(zero.claimed, '100.0');
  assert.equal(
    zero.status,
    'Rejected',
    'Cancellation without a proven replacement still needs review',
  );
  assert.match(zero.notes, /cancelled/);
});

test('wrapped provider names and a single shared payment date survive multi-claim statements', () => {
  const text =
    (statement() + '\n' + statement({ ref: OTHER }))
      .replaceAll('Payment date: 02/01/2000\n', '')
      .replaceAll('For treatment at Example Clinic', 'For treatment at Example\nClinic') +
    '\nPayment date    02/01/2000';
  const records = parseStatementText(text, 'test_member');
  assert.ok(
    records.every((r) => r.provider === 'Example Clinic' && r.payment_date === '2000-01-02'),
  );
});

test('header, inline and shared payment dates stay scoped to their assessments', () => {
  const first = statement({ date: '02/01/2000' });
  const second = statement({ ref: OTHER, date: '09/01/2000' });
  const inline = (text) =>
    text.replace(/Payment date: ([^\n]+)\n(For Claim [^\n]+)\n/, '$2\nPayment date: $1\n');
  for (const text of [first + '\n' + second, inline(first) + '\n' + inline(second)]) {
    const rows = parseStatementText(text, 'test_member');
    assert.deepEqual(
      rows.map((r) => r.errors),
      [[], []],
    );
    assert.deepEqual(
      rows.map((r) => r.payment_date),
      ['2000-01-02', '2000-01-09'],
    );
  }
  const ambiguous = parseStatementText(first + '\nPayment date: 09/01/2000', 'test_member')[0];
  assert.ok(ambiguous.errors.some((e) => e.code === 'AMBIGUOUS_PAYMENT_DATE'));
  for (const date of ['31/02/2000', '02/01/20000', '02/01/20', '29/02/2001']) {
    assert.ok(record({ date }).errors.some((e) => e.code === 'INVALID_PAYMENT_DATE'));
  }
  assert.deepEqual(record({ date: '29/02/2000' }).errors, []);
});

test('conversion summaries validate per-claim and combined payments across claim headings', () => {
  const first = convertedStatement({ nonPayable: false });
  const second = convertedStatement({ ref: OTHER, nonPayable: false });
  const combined =
    first.slice(0, first.indexOf('How we calculate')) +
    '\n' +
    second.replace('GBP 64.00', 'GBP 128.00');
  for (const text of [first + '\n' + second, combined]) {
    const rows = parseStatementText(text, 'test_member');
    assert.deepEqual(
      rows.map((r) => r.errors),
      [[], []],
    );
    assert.deepEqual(
      rows.map((r) => r.paid),
      ['64.0', '64.0'],
    );
  }
  for (const text of [
    combined.replace('GBP 128.00', 'GBP 64.00'),
    combined.replace('GBP 128.00', 'EUR 128.00'),
    combined.replace('GBP 128.00', 'GBP 128.005'),
  ]) {
    const rows = parseStatementText(text, 'test_member');
    assert.ok(rows.every((r) => r.errors.some((e) => e.code === 'INVALID_CONVERSION_TOTAL')));
  }
});
test('converted claims retain valid summaries beside ordinary claims in either order', () => {
  for (const text of [
    statement() + '\n' + convertedStatement({ ref: OTHER }),
    convertedStatement() + '\n' + statement({ ref: OTHER }),
  ]) {
    assert.deepEqual(
      parseStatementText(text, 'test_member').map((r) => r.errors),
      [[], []],
    );
  }
});

test('repeated claim headings reject overlapping invoice sets within the same PDF', () => {
  const first = statement();
  const second = statement()
    .slice(statement().indexOf('For treatment at'))
    .replace('DEMO-1', 'DEMO-2');
  const text = first + '\n' + second + '\n' + statement().replace('DEMO-1', 'DEMO-2');
  const rows = parseStatementText(text, 'test_member');
  assert.equal(rows.length, 1);
  assert.ok(rows[0].errors.some((e) => e.code === 'AMBIGUOUS_INVOICES'));
});

test('corrected paid assessments clear automatic flags while partial, rejected, pending and personal follow-ups remain', () => {
  const paid = record({ paid: '100.00' });
  const partial = { ...record(), claim_ref: OTHER };
  const rejected = { ...record({ paid: '0.00' }), claim_ref: 'CL000101000003' };
  const awaiting = {
    ...paid,
    claim_ref: 'CL000101000004',
    status: 'No statement in portal (unassessed?)',
    claimed: '',
    paid: '',
  };
  const rows = [paid, partial, rejected, awaiting];
  assert.deepEqual(
    queryClaims(rows, { view: 'attention' })
      .map((row) => row.claim_ref)
      .sort(),
    [partial.claim_ref, rejected.claim_ref, awaiting.claim_ref],
  );
  for (const followUp of [{ pinned: true }, { followUpOn: '2000-01-03' }]) {
    assert.equal(
      queryClaims(rows, { view: 'attention' }, { [REF]: { ...emptyFollowUp(), ...followUp } })
        .length,
      4,
    );
  }
  assert.equal(queryClaims(rows, { view: 'attention' }, {}, {}, [REF]).length, 4);
});

test('multiple converted invoice payments must agree with the statement payment currency and total', () => {
  const first = convertedStatement({ nonPayable: false });
  const second = first
    .slice(first.indexOf('For treatment at'), first.indexOf('How we calculate'))
    .replace('DEMO-1', 'DEMO-2');
  const combined = first.replace('How we calculate', second + '\nHow we calculate');
  assert.ok(
    parseStatementText(combined, 'test_member')[0].errors.some(
      (e) => e.code === 'INVALID_CONVERSION_TOTAL',
    ),
  );
  const valid = parseStatementText(
    combined.replace('Payment amount    GBP 64.00', 'Payment amount    GBP 128.00'),
    'test_member',
  )[0];
  assert.deepEqual(valid.errors, []);
  assert.equal(valid.claimed, '160.0');
  assert.equal(valid.paid, '128.0');
  assert.equal(valid.status, 'Paid in Full');
});

test('full payment, zero rejection and plan-rate exception', () => {
  assert.equal(record({ paid: '100.00' }).status, 'Paid in Full');
  assert.equal(record({ paid: '0.00' }).status, 'Rejected');
  assert.equal(
    record({ extra: 'Member is not liable to pay for the shortfall' }).status,
    'Paid at plan rate (member not liable for balance)',
  );
});
test('duplicate wording classifies only an assessment with a zero authoritative total', () => {
  const r = record({
    paid: '0.00',
    extra: "We won't pay this cost because we've reviewed it before",
  });
  assert.equal(r.paid, '0.0');
  assert.match(r.status, /^Duplicate/);
  const paid = record({ extra: "We won't pay this cost because we've reviewed it before" });
  assert.equal(paid.paid, '80.0');
  assert.equal(paid.status, 'Partially Paid');
});

test('a declined duplicate item never erases other payments in the same claim', () => {
  const text = statement().replace(
    'Total payment made',
    "01/01/2000    Non Payable Item    £50.00\nWe won't pay this cost because we've reviewed it before\nTotal payment made",
  );
  const r = parseStatementText(text, 'test_member')[0];
  assert.deepEqual(r.errors, []);
  assert.equal(r.claimed, '150.0');
  assert.equal(r.paid, '80.0');
  assert.equal(r.status, 'Partially Paid');
  assert.equal(mergeRecords([r], opts()).rows[0].paid, '80.0');
  const legacy = opts();
  mergeRecords([{ ...r, paid: '0.0', status: 'Duplicate - declined (already assessed)' }], legacy);
  const repaired = mergeRecords([r], legacy);
  assert.equal(repaired.updated.length, 1);
  assert.equal(repaired.rows[0].paid, '80.0');
  assert.equal(repaired.rows[0].status, 'Partially Paid');
  assert.equal(mergeRecords([r], legacy).updated.length, 0);
  const converted = parseStatementText(
    convertedStatement() + "\nWe won't pay this cost because we've reviewed it before",
    'test_member',
  )[0];
  assert.deepEqual(converted.errors, []);
  assert.equal(converted.paid, '64.0');
  assert.equal(converted.status, 'Partially Paid');
});
test('missing total refuses a master write', () => {
  const r = parseStatementText(statement().replace(/Total payment[^\n]+/, ''), 'test_member')[0];
  const o = opts();
  assert.throws(() => mergeRecords([r], o), /authoritative payment total/);
  assert.equal(fs.existsSync(o.masterPath), false);
});
test('multi-claim statements retain separate totals', () => {
  const rows = parseStatementText(
    statement() + '\n' + statement({ ref: OTHER, paid: '100.00' }),
    'test_member',
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].paid, '80.0');
  assert.equal(rows[1].paid, '100.0');
});

test('a single total row can contain multiple amount columns and a wrapped payee', () => {
  for (const total of [
    'Total payment made to you    £100.00    £20.00    £80.00',
    'Total payment made to your healthcare    £100.00    £20.00    £80.00\nprovider',
  ]) {
    const r = parseStatementText(
      statement().replace('Total payment made to you    £80.00', total),
      'test_member',
    )[0];
    assert.deepEqual(r.errors, []);
    assert.equal(r.paid, '80.0');
    assert.equal(r.paid_to, total.includes('healthcare') ? 'provider' : 'you');
    assert.equal(mergeRecords([r], opts()).added.length, 1);
  }
});

test(
  'malformed payment totals defer the claim instead of using a partial amount',
  { skip: !pdfAvailable },
  () => {
    process.env.SCUPA_PDFTOTEXT = path.resolve('vendor/xpdf/pdftotext.exe');
    const raw = folder();
    const directory = path.join(raw, 'test_member', REF);
    fs.mkdirSync(directory, { recursive: true });
    const pdf = path.join(directory, 'statement_1_demo.pdf');
    for (const total of ['£80.005', '£8,0.00', '£80.00abc', '£80.00    £2.005']) {
      fs.writeFileSync(
        pdf,
        syntheticPdf(statement().replace('to you    £80.00', `to you    ${total}`)),
      );
      const result = parseRawDir({ rawDir: raw, parsedPath: path.join(raw, 'parsed.json') });
      assert.deepEqual(result.pending, [{ member: 'test_member', claim_ref: REF }]);
      assert.equal(result.records[0].paid, '');
    }
  },
);
test('currency headers are honoured and uncertain currencies cannot merge', () => {
  const plain = statement().replaceAll('£', '');
  for (const code of ['GBP', 'EUR']) {
    const r = parseStatementText(`Currency: ${code}\n` + plain, 'test_member')[0];
    assert.equal(r.currency, code);
    assert.equal(r.warnings.length, 0);
  }
  for (const text of [
    plain,
    'Currency: USD\n' + plain,
    'Currency: BHD\n' + statement(),
    'Currency: EUR\n' + statement(),
    statement().replaceAll('£', '¥'),
  ]) {
    const r = parseStatementText(text, 'test_member')[0];
    const o = opts();
    assert.equal(r.currency, '');
    assert.ok(r.errors.some((error) => error.code.endsWith('_CURRENCY')));
    assert.throws(() => mergeRecords([r], o), /Invalid parsed/);
    assert.equal(fs.existsSync(o.masterPath), false);
  }
});
test('multi-claim documents determine currency per segment without mixing totals', () => {
  const rows = parseStatementText(
    statement() + '\n' + statement({ ref: OTHER }).replaceAll('£', '€'),
    'test_member',
  );
  assert.deepEqual(
    rows.map((r) => r.currency),
    ['GBP', 'EUR'],
  );
  const mixed = parseStatementText(
    convertedStatement() + '\n' + statement({ ref: OTHER, paid: '100.00' }),
    'test_member',
  );
  assert.deepEqual(
    mixed.map((r) => r.errors),
    [[], []],
  );
  assert.deepEqual(
    mixed.map((r) => [r.currency, r.paid_currency, r.claimed, r.paid]),
    [
      ['EUR', 'GBP', '100.0', '64.0'],
      ['GBP', 'GBP', '100.0', '100.0'],
    ],
  );
});
test('labelled conversions keep claim and payment currencies separate, including payment status', () => {
  for (const [from, to] of [
    ['EUR', 'GBP'],
    ['GBP', 'EUR'],
  ]) {
    for (const nonPayable of [true, false]) {
      const r = parseStatementText(convertedStatement({ from, to, nonPayable }), 'test_member')[0];
      assert.deepEqual(r.errors, []);
      assert.equal(r.currency, from);
      assert.equal(r.paid_currency, to);
      assert.equal(r.claimed, nonPayable ? '100.0' : '80.0');
      assert.equal(r.paid, '64.0');
      assert.equal(r.status, nonPayable ? 'Partially Paid' : 'Paid in Full');
      const o = opts();
      assert.equal(mergeRecords([r], o).added.length, 1);
      assert.equal(mergeRecords([r], o).updated.length, 0);
      const [saved] = loadMaster(o.masterPath);
      assert.equal(saved.paid_currency, to);
      const [exported] = parseCsv(spreadsheetCsv([saved]));
      assert.equal(exported.currency, from);
      assert.equal(exported.paid_currency, to);
    }
  }
});
test('conversion tables without a gross column and numerically equal currencies retain correct status', () => {
  const text = convertedStatement();
  const twoColumns = text
    .replace('                                          Amount excl.\n', '')
    .replace('tax/discount    ', '')
    .replace('                                          (EUR)\n', '')
    .replace('100.00    80.00    64.00', '80.00    64.00')
    .replace('20.00    20.00    16.00', '20.00    16.00');
  const simple = parseStatementText(twoColumns, 'test_member')[0];
  assert.deepEqual(simple.errors, []);
  assert.equal(simple.claimed, '100.0');
  assert.equal(simple.paid, '64.0');
  const equalNumbers = parseStatementText(
    text.replaceAll('64.00', '100.00').replaceAll('16.00', '25.00'),
    'test_member',
  )[0];
  assert.deepEqual(equalNumbers.errors, []);
  assert.equal(equalNumbers.claimed, equalNumbers.paid);
  assert.equal(equalNumbers.status, 'Partially Paid');
});
test('incomplete or conflicting conversion evidence preserves the master', () => {
  const text = convertedStatement();
  assert.deepEqual(
    parseStatementText(
      text.replace(
        'Treatment date    Benefit or deduction',
        'Treatment   date    Benefit  or   deduction',
      ),
      'test_member',
    )[0].errors,
    [],
  );
  const original = record();
  for (const bad of [
    text.replaceAll('EUR', 'GBP'),
    text
      .replace('Amount (EUR)    Amount (GBP)', 'Amount (GBP)')
      .replace('(EUR)', '(GBP)')
      .replace('100.00    80.00    64.00', '100.00    64.00')
      .replace('20.00    20.00    16.00', '20.00    16.00'),
    text.replaceAll('Amount (EUR)', 'Amount').replaceAll('(EUR)', ''),
    text.replace('Amount (EUR)    Amount (GBP)', 'Amount    Amount'),
    text.replace('100.00    80.00    64.00', '100.00    80.00'),
    text.replace('100.00    80.00    64.00', '100.00    £80.00    £64.00'),
    text.replace(
      'Total payment made to you    80.00    64.00',
      'Total payment made to you    £80.00    £64.00',
    ),
    text.replace(
      'Total payment made to you    80.00    64.00',
      'Total payment made to you    64.00',
    ),
    text.replace('Payment amount    GBP 64.00', 'Payment amount    GBP 99.00'),
    text.replace('Payment amount    GBP 64.00', 'Payment amount    EUR 64.00'),
    text.replaceAll('GBP', 'USD'),
    text.replaceAll('GBP', 'BHD'),
    text.replace(
      'Total payment made to you',
      'Treatment date    Benefit or deduction    Amount (GBP)    Amount (EUR)\nTotal payment made to you',
    ),
  ]) {
    const o = opts();
    mergeRecords([original], o);
    const before = fs.readFileSync(o.masterPath);
    const r = parseStatementText(bad, 'test_member')[0];
    assert.ok(r.errors.length, bad);
    assert.throws(() => mergeRecords([r], o), /Invalid parsed/);
    assert.deepEqual(fs.readFileSync(o.masterPath), before);
  }
});
test('legacy single-currency masters upgrade only on a successful write and retain a backup', () => {
  const o = opts();
  const legacyHeaders = util.HEADERS.filter((field) => field !== 'paid_currency');
  const before = toCsv([record()], legacyHeaders);
  fs.writeFileSync(o.masterPath, before);
  assert.equal(loadMaster(o.masterPath)[0].paid_currency, 'GBP');
  mergeRecords([record()], { ...o, dryRun: true });
  assert.equal(fs.readFileSync(o.masterPath, 'utf8'), before);
  assert.equal(fs.existsSync(path.join(path.dirname(o.masterPath), 'backups')), false);
  const invalid = { ...record(), paid_currency: 'USD' };
  assert.throws(() => mergeRecords([invalid], o), /Invalid parsed/);
  assert.equal(fs.readFileSync(o.masterPath, 'utf8'), before);
  assert.throws(
    () => mergeRecords([{ ...record(), paid_currency: 'EUR' }], o),
    /payment currency changed/,
  );
  assert.equal(fs.readFileSync(o.masterPath, 'utf8'), before);
  mergeRecords([record()], o);
  assert.equal(fs.readFileSync(o.masterPath, 'utf8').split('\n')[0], util.HEADERS.join(','));
  const backups = path.join(path.dirname(o.masterPath), 'backups');
  assert.equal(fs.readdirSync(backups).length, 1);
  assert.equal(fs.readFileSync(path.join(backups, fs.readdirSync(backups)[0]), 'utf8'), before);
  mergeRecords([record()], o);
  assert.equal(fs.readdirSync(backups).length, 1);
});
test('unrecognised or conflicting header currency blocks archive parsing', () => {
  const raw = folder();
  const p = path.join(raw, 'test_member', REF);
  fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(path.join(p, 'statement_1_demo.pdf'), 'fixture');
  for (const text of [
    'Currency: USD\n' + statement().replaceAll('£', ''),
    'Currency: EUR\n' + statement(),
  ]) {
    const result = parseRawDir({
      rawDir: raw,
      parsedPath: path.join(folder(), 'parsed.json'),
      extractText: () => text,
    });
    assert.ok(result.stats.errors.some((e) => e.includes('statement currency')));
  }
});
test('adjustment history is not added to current assessment', () => {
  const text =
    `For Claim ${REF}\n01/01/2000    Consultation    £90.00    £90.00\nTotal adjustment payment made to you £10.00\n` +
    statement().slice(statement().indexOf('For treatment at'));
  const r = parseStatementText(text, 'test_member')[0];
  assert.equal(r.claimed, '100.0');
  assert.equal(r.paid, '80.0');
});

test('reassessments use the final amount for each invoice despite padded headings', () => {
  const invoice = (id, category, amount) =>
    [
      `For treatment  at Example Clinic (provider   invoice ${id})`,
      `01/01/2000    ${category}    £${amount}    £${amount}`,
      `Total adjustment payment made to you    £${amount}`,
      `For treatment at Example Clinic (provider invoice  ${id})`,
      `01/01/2000    ${category}    £${amount}`,
      `Total payment made to you    £${amount}`,
    ].join('\n');
  const text =
    `For Claim ${REF}\n` +
    invoice('DEMO-1', 'Dentistry - Routine', '100.00') +
    '\n' +
    invoice('DEMO-2', 'Dentistry - Preventive', '200.00');
  const [result] = parseStatementText(text, 'test_member');
  assert.deepEqual(result.errors, []);
  assert.equal(result.provider, 'Example Clinic');
  assert.equal(result.invoice, 'DEMO-1; DEMO-2');
  assert.equal(result.claimed, '300.0');
  assert.equal(result.paid, '300.0');
  assert.equal(result.is_dental, 'True');
  const [ambiguous] = parseStatementText(
    text.replace('invoice  DEMO-2', 'invoice  DEMO-3'),
    'test_member',
  );
  assert.ok(ambiguous.errors.some(({ code }) => code === 'MISSING_ASSESSMENT'));
  assert.equal(
    parseStatementText(
      statement().replace('Specialist consultation', 'Orthoptic Therapy'),
      'test_member',
    )[0].is_dental,
    'False',
  );
});
test('merge bootstraps and repeated input is idempotent', () => {
  const o = opts();
  assert.equal(mergeRecords([record()], o).added.length, 1);
  assert.equal(mergeRecords([record()], o).added.length, 0);
  assert.equal(loadMaster(o.masterPath).length, 1);
  assert.equal(fs.readdirSync(path.join(path.dirname(o.masterPath), 'backups')).length, 0);
});
test('reassessment backs up and advances payment date', () => {
  const o = opts();
  mergeRecords([record()], o);
  const r = mergeRecords([record({ paid: '100.00', date: '03/01/2000' })], o);
  assert.equal(r.updated.length, 1);
  assert.equal(loadMaster(o.masterPath)[0].payment_date, '2000-01-03');
  assert.equal(fs.readdirSync(path.join(path.dirname(o.masterPath), 'backups')).length, 1);
});

test('restored assessment keeps its payment date consistent with its amounts', () => {
  const o = opts();
  mergeRecords([record({ paid: '100.00', date: '03/01/2000' })], o);
  const result = mergeRecords([record()], o);
  assert.equal(result.updated.length, 1);
  const restored = loadMaster(o.masterPath)[0];
  assert.equal(restored.paid, '80.0');
  assert.equal(restored.payment_date, '2000-01-02');
  assert.equal(mergeRecords([record()], o).updated.length, 0);
});

test('reparse applies metadata corrections, preserves notes and is idempotent', () => {
  const o = opts();
  const original = { ...record(), notes: 'An existing audit note' };
  mergeRecords([original], o);
  const corrected = {
    ...original,
    provider: 'Corrected Example Clinic',
    treatment_date: '1999-12-31',
    benefit_categories: 'Dental treatment',
    is_dental: 'True',
  };
  const result = mergeRecords([corrected], o);
  assert.equal(result.updated.length, 1);
  for (const field of ['provider', 'treatment_date', 'benefit_categories', 'is_dental']) {
    assert.equal(result.rows[0][field], corrected[field]);
    assert.ok(result.updated[0].diffs.some((diff) => diff.field === field));
  }
  assert.match(result.rows[0].notes, /^An existing audit note \| reassessed/);
  const before = fs.readFileSync(o.masterPath);
  assert.equal(mergeRecords([corrected], o).updated.length, 0);
  assert.deepEqual(fs.readFileSync(o.masterPath), before);
  assert.equal(fs.readdirSync(path.join(path.dirname(o.masterPath), 'backups')).length, 1);
  mergeRecords([{ ...corrected, provider: '', treatment_date: '', benefit_categories: '' }], o);
  assert.deepEqual(fs.readFileSync(o.masterPath), before);
});

test('incomplete benefit rows block the whole batch without changing the master', () => {
  const raw = folder();
  const directory = path.join(raw, 'test_member', REF);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'statement_1_demo.pdf'), 'synthetic extractor input');
  const o = opts();
  mergeRecords([record()], o);
  const before = fs.readFileSync(o.masterPath);
  for (const row of [
    '01/01/2000 Dental treatment £50.00 £40.00',
    '01/01/2000    Dental treatment    £50.00 £40.00',
    '01/01/2000    Dental treatment',
    '1/1/2000    Dental treatment    £50.00    £40.00',
    '31/02/2000    Dental treatment    £50.00    £40.00',
    '01/01/20000    Dental treatment    £50.00    £40.00',
    '01/01/2000x    Dental treatment    £50.00    £40.00',
    '01/01/2000    Dental treatment    N/A    £40.00',
    '01/01/2000    Dental treatment    —    £40.00',
    '01/01/2000    Dental treatment    £65.00    £50.00    £40.00',
    '2000-01-01    Dental treatment    £50.00    £40.00',
    '01/01/2000    Dental treatment £50.00    £40.00',
  ]) {
    const text = statement().replace(
      'Total payment made to you    £80.00',
      row + '\nTotal payment made to you    £120.00',
    );
    const parsed = parseRawDir({
      rawDir: raw,
      parsedPath: path.join(folder(), 'parsed.json'),
      extractText: () => text,
    });
    assert.ok(parsed.stats.errors.some((error) => error.includes('UNPARSED_BENEFIT')));
    assert.equal(parsed.records[0].stub, true);
    assert.deepEqual(parsed.pending, [{ member: 'test_member', claim_ref: REF }]);
    const invalid = parseStatementText(text, 'test_member');
    assert.ok(invalid[0].errors.some((error) => error.code === 'UNPARSED_BENEFIT'));
    // Wording is presentation only; neither warnings nor error prose control the gate.
    invalid[0].warnings = [];
    invalid[0].errors.forEach((error) => {
      error.message = 'Changed wording';
    });
    assert.throws(() => mergeRecords([record({ ref: OTHER }), ...invalid], o), /UNPARSED_BENEFIT/);
    assert.deepEqual(fs.readFileSync(o.masterPath), before);
  }
});

test('valid multiple benefit rows retain every amount and category', () => {
  const text = statement().replace(
    'Total payment made to you    £80.00',
    '01/01/2000    Dental treatment    £50.00    £40.00\nTotal payment made to you    £120.00',
  );
  const r = parseStatementText(text, 'test_member')[0];
  assert.deepEqual(r.errors, []);
  assert.equal(r.claimed, '150.0');
  assert.equal(r.paid, '120.0');
  assert.equal(r.is_dental, 'True');
  assert.equal(mergeRecords([r], opts()).added.length, 1);
});

test('ambiguous totals cannot write even when duplicate wording is present', () => {
  const o = opts();
  for (const text of [
    statement() + '\nTotal payment made to your healthcare provider    £20.00',
    'Total payment made to you    £80.00\n' + statement(),
    statement({ extra: "We won't pay this cost because we've reviewed it before" }) +
      '\nTotal payment made to you    £0.00',
  ]) {
    const r = parseStatementText(text, 'test_member')[0];
    assert.ok(r.errors.some((error) => error.code === 'AMBIGUOUS_PAYMENT_TOTAL'));
    assert.throws(() => mergeRecords([r], o), /AMBIGUOUS_PAYMENT_TOTAL/);
    assert.equal(fs.existsSync(o.masterPath), false);
  }
});
test('wrong owner and changed currency cannot overwrite master', () => {
  const o = opts();
  mergeRecords([record()], o);
  const before = fs.readFileSync(o.masterPath);
  assert.throws(() => mergeRecords([{ ...record(), member: 'other_member' }], o), /belongs to/);
  assert.throws(() => mergeRecords([{ ...record(), currency: 'EUR' }], o), /currency changed/);
  assert.deepEqual(fs.readFileSync(o.masterPath), before);
});
test('dry run does not create master', () => {
  const o = opts();
  const result = mergeRecords([record()], { ...o, dryRun: true });
  assert.equal(result.added.length, 1);
  assert.equal(fs.existsSync(o.masterPath), false);
});
test('stub never downgrades paid assessment', () => {
  const o = opts();
  mergeRecords([record()], o);
  mergeRecords(
    [
      {
        ...record(),
        stub: true,
        claimed: '',
        paid: '',
        status: 'No statement in portal (unassessed?)',
      },
    ],
    o,
  );
  assert.equal(loadMaster(o.masterPath)[0].paid, '80.0');
});
test('invalid amounts and duplicate master rows fail closed', () => {
  const o = opts();
  assert.throws(() => mergeRecords([{ ...record(), paid: 'NaN' }], o), /Invalid parsed/);
  fs.writeFileSync(o.masterPath, toCsv([record(), record()], util.HEADERS));
  assert.throws(() => mergeRecords([], o), /duplicate master/);
  for (const fields of [{ paid: 'broken' }, { claimed: '100.005' }, { paid_currency: '' }]) {
    const original = toCsv([{ ...record(), ...fields }], util.HEADERS);
    fs.writeFileSync(o.masterPath, original);
    assert.throws(
      () => mergeRecords([record({ ref: OTHER })], o),
      /Invalid amount or currency in master/,
    );
    assert.equal(fs.readFileSync(o.masterPath, 'utf8'), original);
  }
});
test('CSV round trips quotes, commas and newlines and rejects malformed rows', () => {
  const r = { first: 'a,"b"\nc', second: 'x' };
  assert.deepEqual(parseCsv(toCsv([r], ['first', 'second'])), [r]);
  assert.throws(() => parseCsv('a,b\n"unclosed'), /Unterminated/);
  assert.throws(() => parseCsv('a,b\nonlyone\n'), /field count/);
  assert.throws(() => parseCsv('a,b\n12"3",4\n'), /Unexpected quote/);
  assert.throws(() => parseCsv('a,b\n"12"3,4\n'), /Unexpected text/);
  assert.deepEqual(parseCsv('a,b\r\n"x","y\r"\r\n'), [{ a: 'x', b: 'y\r' }]);
});
test('master reads refuse duplicate ownership, unknown members and damaged text before merge', () => {
  const o = opts();
  const original = toCsv([record()], util.HEADERS);
  for (const damaged of [
    toCsv([record(), { ...record(), member: 'other_member' }], util.HEADERS),
    original.replace('test_member', 'missing_member'),
    original.replace(REF, 'missing_ref'),
    original.replace('80.0', '8"0".0'),
    Buffer.concat([Buffer.from(original.trimEnd()), Buffer.from([0xff])]),
  ]) {
    fs.writeFileSync(o.masterPath, damaged);
    assert.throws(() => loadMaster(o.masterPath));
    assert.throws(() => mergeRecords([record({ ref: OTHER })], o));
    assert.deepEqual(fs.readFileSync(o.masterPath), Buffer.from(damaged));
  }
});
test('linked master and backup folders cannot redirect writes and linked reports stay pending', () => {
  const external = folder();
  const link = (file) =>
    fs.symlinkSync(external, file, process.platform === 'win32' ? 'junction' : 'dir');
  const o = opts();
  const linkedMaster = path.join(path.dirname(o.masterPath), 'master');
  link(linkedMaster);
  assert.throws(
    () => mergeRecords([record()], { ...o, masterPath: path.join(linkedMaster, 'claims.csv') }),
    /Linked archive/,
  );
  link(o.reportsDir);
  assert.equal(mergeRecords([record()], o).reportPending, true);
  assert.ok(fs.existsSync(o.masterPath + '.pending-report.json'));
  const backup = opts();
  fs.writeFileSync(backup.masterPath, toCsv([record()], util.HEADERS));
  link(path.join(path.dirname(backup.masterPath), 'backups'));
  assert.throws(() => mergeRecords([record({ ref: OTHER })], backup), /Linked archive/);
  assert.equal(loadMaster(backup.masterPath).length, 1);
  assert.deepEqual(fs.readdirSync(external), []);
});
test('export neutralises spreadsheet formulas without changing canonical rows', () => {
  const r = { ...record(), provider: '  =HYPERLINK("example")' };
  assert.match(spreadsheetCsv([r]), /' {2}=HYPERLINK/);
  assert.equal(r.provider.startsWith('  ='), true);
  assert.throws(() => exportCsv(util.MASTER), /outside/);
});
test('PDF revisions preserve original and identical-download modification time', () => {
  const p = folder();
  const a = syntheticPdf(statement());
  const b = syntheticPdf(statement({ paid: '100.00' }));
  const file = archivePdf(p, 'statement_1_demo.pdf', a);
  const modified = fs.statSync(path.join(p, file)).mtimeMs;
  assert.equal(archivePdf(p, file, a), file);
  assert.equal(fs.statSync(path.join(p, file)).mtimeMs, modified);
  assert.match(archivePdf(p, file, b), /revision/);
  assert.deepEqual(fs.readFileSync(path.join(p, file)), a);
  assert.throws(() => archivePdf(p, file, Buffer.from('<html>Login</html>')), /not a complete PDF/);
});

test('a changed revision is preserved and the checkpoint uses the newly downloaded bytes', () => {
  const directory = folder();
  const filename = 'statement_1_demo.pdf';
  const body = syntheticPdf(statement({ paid: '90.00' }));
  const edited = syntheticPdf(statement({ paid: '70.00' }));
  archivePdf(directory, filename, syntheticPdf(statement()));
  const revision = archivePdf(directory, filename, body);
  fs.writeFileSync(path.join(directory, revision), edited);
  const file = {
    href: 'https://membersworld.bupaglobal.com/api/sitecore/Plan/DownloadFile?fileId=synthetic',
    filename,
  };
  const progress = downloadProgress(directory, [file]);
  assert.throws(() => progress.save(file, revision, body), /differs from the download/);
  const saved = archivePdf(directory, filename, body);
  assert.notEqual(saved, revision);
  assert.deepEqual(fs.readFileSync(path.join(directory, revision)), edited);
  assert.deepEqual(fs.readFileSync(path.join(directory, saved)), body);
  progress.save(file, saved, body);
  assert.equal(downloadProgress(directory, [file]).reuse(file), saved);
  assert.equal(archivePdf(directory, filename, body), saved);
});

test('an older checkpoint without a committed selection cannot supply an assessment', () => {
  const raw = folder();
  const directory = path.join(raw, 'test_member', REF);
  fs.mkdirSync(directory, { recursive: true });
  const filename = 'statement_1_demo.pdf';
  fs.writeFileSync(path.join(directory, filename), syntheticPdf(statement()));
  const file = {
    href: 'https://membersworld.bupaglobal.com/api/sitecore/Plan/DownloadFile?fileId=synthetic',
    filename,
  };
  const parse = () =>
    parseRawDir({
      rawDir: raw,
      parsedPath: path.join(raw, 'parsed.json'),
      extractText: () => statement(),
    });
  assert.equal(parse().records[0].paid, '80.0', 'Archives predating checkpoints still parse');
  downloadProgress(directory, [file]).save(file, filename);
  assert.equal(parse().records[0].paid, '');
});

test('legacy PDF selections refuse nonregular entries and malformed baseline metadata', () => {
  const directory = folder();
  fs.mkdirSync(path.join(directory, 'statement_1_demo.pdf'));
  assert.throws(() => currentClaimFiles(directory), /regular files/);
  const other = folder();
  fs.writeFileSync(
    path.join(other, 'current.json'),
    JSON.stringify({ schemaVersion: 1, files: [], legacy: 'true' }),
  );
  assert.throws(() => currentClaimFiles(other), /current.json/);
});
test(
  'current PDF selection follows restored revisions without changing archived files',
  { skip: !pdfAvailable },
  () => {
    process.env.SCUPA_PDFTOTEXT = path.resolve('vendor/xpdf/pdftotext.exe');
    const raw = folder();
    const directory = path.join(raw, 'test_member', REF);
    fs.mkdirSync(directory, { recursive: true });
    const o = opts();
    const a = syntheticPdf(statement());
    const b = syntheticPdf(statement({ paid: '100.00' }));
    const parse = () => parseRawDir({ rawDir: raw, parsedPath: path.join(raw, 'parsed.json') });
    const files = new Map();
    for (const [body, paid] of [
      [a, '80.0'],
      [b, '100.0'],
      [a, '80.0'],
      [b, '100.0'],
    ]) {
      const file = archivePdf(directory, 'statement_1_demo.pdf', body);
      if (!files.has(file)) {
        const date = new Date(body === a ? '2000-01-01' : '2000-01-03');
        fs.utimesSync(path.join(directory, file), date, date);
        files.set(file, body);
      }
      util.atomicWrite(
        path.join(directory, 'current.json'),
        JSON.stringify({ schemaVersion: 1, files: [file] }),
      );
      approveAssessment(directory, file);
      const parsed = parse();
      assert.deepEqual(parsed.stats.errors, []);
      assert.equal(parsed.records[0].paid, paid);
      mergeRecords(parsed.records, o);
      assert.equal(loadMaster(o.masterPath)[0].paid, paid);
      const before = fs.readFileSync(o.masterPath);
      assert.equal(mergeRecords(parse().records, o).updated.length, 0);
      assert.deepEqual(fs.readFileSync(o.masterPath), before);
    }
    assert.equal(files.size, 2);
    for (const [file, body] of files) {
      assert.deepEqual(fs.readFileSync(path.join(directory, file)), body);
      assert.equal(
        fs.statSync(path.join(directory, file)).mtimeMs,
        Date.parse(body === a ? '2000-01-01' : '2000-01-03'),
      );
    }
  },
);

test('invalid current-file metadata blocks parsing instead of falling back to history', () => {
  const raw = folder();
  const directory = path.join(raw, 'test_member', REF);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'statement_1_demo.pdf'), 'synthetic');
  for (const content of [
    '{broken',
    JSON.stringify({ schemaVersion: 2, files: [] }),
    JSON.stringify({ schemaVersion: 1, files: ['missing.pdf'] }),
    JSON.stringify({ schemaVersion: 1, files: ['../statement_1_demo.pdf'] }),
    JSON.stringify({ schemaVersion: 1, files: ['statement_1_demo.pdf', 'statement_1_demo.pdf'] }),
  ]) {
    fs.writeFileSync(path.join(directory, 'current.json'), content);
    const parsed = parseRawDir({
      rawDir: raw,
      parsedPath: path.join(raw, 'parsed.json'),
      extractText: () => {
        throw new Error('Must not fall back to historical PDFs');
      },
    });
    assert.equal(parsed.records.length, 0);
    assert.equal(parsed.stats.errors.length, 1);
    assert.match(parsed.stats.errors[0], /current\.json/);
  }
});

test('incremental sync includes untracked and awaiting claims outside the overlap', () => {
  const untracked = 'CL000101000003';
  const claims = [REF, OTHER, untracked].map((claimId) => ({
    claimId,
    recievedDate: '01/01/2000',
  }));
  const incremental = {
    since: '000201',
    archived: new Set([REF, OTHER]),
    awaiting: new Set([OTHER]),
  };
  // All three references predate this cutoff; skip only the already assessed claim.
  assert.deepEqual(selectClaims(claims, incremental), claims.slice(1));
  assert.deepEqual(selectClaims(claims, { ...incremental, since: '000101' }), claims);
  assert.deepEqual(selectClaims(claims, { ...incremental, fullRefresh: true }), claims);
  assert.deepEqual(selectClaims([], { ...incremental, fullRefresh: true }), []);
});

test('member verification refuses foreign and unknown known-member lists', () => {
  const sets = { test_member: new Set([REF]), other_member: new Set([OTHER]) };
  assert.equal(verifyMemberRefs('test_member', [REF], sets), true);
  assert.throws(() => verifyMemberRefs('test_member', [REF, OTHER], sets), /known refs/);
  assert.throws(() => verifyMemberRefs('test_member', [], sets), /no known/);
  assert.equal(verifyMemberRefs('new_member', [], sets), false);
});
test('navigation is same-origin and tolerates UK spelling and locale prefix', () => {
  assert.equal(
    resolveNavigationHref(
      [{ href: '/en/plan/dependants', text: 'Your dependants overview' }],
      '/plan/dependants',
      'https://membersworld.bupaglobal.com',
    ),
    '/en/plan/dependants',
  );
  assert.equal(
    resolveNavigationHref(
      [{ href: 'https://evil.example/plan', text: 'Manage plan' }],
      '/plan',
      'https://membersworld.bupaglobal.com',
    ),
    null,
  );
});
test('dependant claims navigation requires its member ID despite earlier global links', () => {
  const origin = 'https://membersworld.bupaglobal.com';
  const links = [
    { href: '/en/my-claims', text: 'My claims' },
    { href: '/my-claims', text: 'My claims' },
    { href: '/en/my-claims?memberid=another', text: 'View all claims' },
    { href: 'https://example.invalid/my-claims?memberid=second', text: 'View all claims' },
    { href: '/en/my-claims?memberid=second&MemberId=another', text: 'View all claims' },
    { href: '/en/my-claims?MemberId=second', text: 'View all claims' },
  ];
  assert.equal(
    resolveNavigationHref(links, '/my-claims', origin, 'second'),
    '/en/my-claims?MemberId=second',
  );
  assert.equal(resolveNavigationHref(links.slice(0, -1), '/my-claims', origin, 'second'), null);
  assert.equal(resolveNavigationHref(links, '/my-claims', origin), '/en/my-claims');
});

test('exact member links reject ambiguous and substring matches', () => {
  const links = [
    { href: '/member/1', text: 'Example Person' },
    { href: '/member/2', text: 'Example Person Junior' },
  ];
  assert.match(uniqueMemberHref(links, 'Example Person'), /member\/1$/);
  assert.throws(
    () =>
      uniqueMemberHref([...links, { href: '/member/3', text: 'Example Person' }], 'Example Person'),
    /uniquely/,
  );
  assert.throws(() => uniqueMemberHref(links, 'Example'), /uniquely/);
  const card = {
    href: '/en/plan?memberid=synthetic',
    text: 'Second Person (Partner) View plan',
    memberCardTitle: 'Second Person (Partner)',
  };
  assert.match(uniqueMemberHref([card], 'Second Person'), /memberid=synthetic$/);
  assert.throws(
    () => uniqueMemberHref([{ ...card, title: 'Third Person' }], 'Third Person'),
    /uniquely/,
  );
  assert.throws(() => uniqueMemberHref([card], 'Second'), /uniquely/);
  assert.throws(
    () => uniqueMemberHref([card, { ...card, href: '/en/plan?memberid=other' }], 'Second Person'),
    /uniquely/,
  );
});
test('exclusive operation lock prevents simultaneous writes', () => {
  const release = acquireLock();
  assert.throws(acquireLock, (e) => e.code === 'BUSY');
  release();
  const again = acquireLock();
  again();
});
test('setup refuses changing an existing household', () => {
  assert.throws(
    () => setup(['Example Person']),
    (e) => e.code === 'ALREADY_CONFIGURED',
  );
});
test('retries stop for permanent errors', async () => {
  let calls = 0;
  await assert.rejects(() =>
    retry(
      () => {
        calls++;
        throw Object.assign(new Error('Permanent'), { retryable: false });
      },
      { delayMs: 1 },
    ),
  );
  assert.equal(calls, 1);
});

test('download diagnostics classify content without retaining text or authentication data', () => {
  const secret = '<html><form><input name="token" value="private-test-value"></form></html>';
  const info = describeDownload(Buffer.from(secret), 200, 'text/html; charset=UTF-8');
  assert.equal(info.format, 'html');
  assert.equal(info.pdfHeader, false);
  assert.equal(info.pdfTrailer, false);
  assert.doesNotMatch(JSON.stringify(info), /private-test-value|token|<form/);
  assert.equal(describeDownload(Buffer.alloc(0), 200).format, 'empty');
  assert.equal(describeDownload(Buffer.from([0xff, 0xd8, 0xff]), 200).format, 'jpeg');
});

test('PDF validation accepts cross-reference streams and rejects a wrong trailer offset', () => {
  const header = '%PDF-1.5\n';
  const object =
    '1 0 obj\n<< /Type /XRef /Length 4 /Size 1 /W [1 2 1] >>\nstream\n\x00\x00\x00\xff\nendstream\nendobj\n';
  const trailer = `startxref\n${header.length}\n%%EOF\n`;
  assert.doesNotThrow(() => validatePdf(Buffer.from(header + object + trailer, 'latin1')));
  assert.throws(
    () => validatePdf(Buffer.from(header + object + 'startxref\n1\n%%EOF\n', 'latin1')),
    /not a complete PDF/,
  );
  assert.throws(
    () =>
      validatePdf(
        Buffer.from(header + object.replace('/XRef', '/SomethingElse') + trailer, 'latin1'),
      ),
    /not a complete PDF/,
  );
});

test('invalid direct downloads fall back to the browser and still require a complete PDF', async () => {
  const href =
    'https://membersworld.bupaglobal.com/api/sitecore/Plan/DownloadFile?fileId=synthetic';
  const pdf = syntheticPdf(statement());
  for (const first of [
    Buffer.from('<html>Temporarily unavailable</html>'),
    Buffer.from('%PDF-1.4\ntruncated'),
  ]) {
    const invalid = [];
    let disposed = 0,
      browserRequests = 0;
    const context = {
      request: {
        get: async () => ({
          status: () => 200,
          headers: () => ({ 'content-type': 'application/pdf' }),
          url: () => href,
          body: async () => first,
          dispose: async () => {
            disposed++;
          },
        }),
      },
    };
    const page = {
      evaluate: async () => {
        browserRequests++;
        return {
          status: 200,
          url: href,
          base64: pdf.toString('base64'),
          contentType: 'application/pdf',
          tooLarge: false,
        };
      },
    };
    assert.deepEqual(
      await downloadPdf(page, context, href, { onInvalid: (details) => invalid.push(details) }),
      pdf,
    );
    assert.equal(disposed, 1);
    assert.equal(browserRequests, 1);
    assert.equal(invalid.length, 1);
    assert.equal(invalid[0].transport, 'request-context');
  }
});

test('invalid responses from both transports remain refused with useful safe diagnostics', async () => {
  const href =
    'https://membersworld.bupaglobal.com/api/sitecore/Plan/DownloadFile?fileId=synthetic';
  const body = Buffer.from(
    '<html>Private response text must not be retained\n%PDF-1.7\n%%EOF\n</html>',
  );
  const invalid = [];
  const context = {
    request: {
      get: async () => ({
        status: () => 200,
        headers: () => ({ 'content-type': 'text/html' }),
        url: () => href,
        body: async () => body,
        dispose: async () => {},
      }),
    },
  };
  const page = {
    evaluate: async () => ({
      status: 200,
      url: href,
      base64: body.toString('base64'),
      contentType: 'text/html',
      tooLarge: false,
    }),
  };
  await assert.rejects(
    () => downloadPdf(page, context, href, { onInvalid: (details) => invalid.push(details) }),
    (error) => {
      assert.equal(error.code, 'INVALID_PDF_DOWNLOAD');
      assert.match(error.message, /HTTP 200; text\/html; html/);
      assert.doesNotMatch(error.message, /Private response text/);
      assert.equal(error.retryable, true);
      return true;
    },
  );
  assert.equal(invalid.length, 2);
  assert.doesNotMatch(JSON.stringify(invalid), /Private response text/);
});

test('a maintenance response stops downloads without retrying or logging the page', async () => {
  const href =
    'https://membersworld.bupaglobal.com/api/sitecore/Plan/DownloadFile?fileId=synthetic';
  const context = {
    request: {
      get: async () => ({
        status: () => 200,
        headers: () => ({ 'content-type': 'text/html' }),
        url: () => href,
        body: async () => Buffer.from('<h1>We are updating MembersWorld</h1>'),
        dispose: async () => {},
      }),
    },
  };
  await assert.rejects(downloadPdf({}, context, href, { onInvalid: () => assert.fail() }), {
    code: 'BUPA_MAINTENANCE',
    retryable: false,
  });
});

test('login bodies trigger sign-in recovery even with a PDF content type', async () => {
  const href =
    'https://membersworld.bupaglobal.com/api/sitecore/Plan/DownloadFile?fileId=synthetic';
  let disposed = false;
  const context = {
    request: {
      get: async () => ({
        status: () => 200,
        headers: () => ({ 'content-type': 'application/pdf' }),
        url: () => href,
        body: async () =>
          Buffer.from('<html><input type="password"><!-- %PDF-1.7 %%EOF --></html>'),
        dispose: async () => {
          disposed = true;
        },
      }),
    },
  };
  const page = { evaluate: async () => assert.fail('Must pause for manual sign-in') };
  await assert.rejects(() => downloadPdf(page, context, href), { code: 'SESSION_EXPIRED' });
  assert.equal(disposed, true);
});

test('browser fallback refuses redirects, oversized bodies and foreign download links', async () => {
  const href =
    'https://membersworld.bupaglobal.com/api/sitecore/Plan/DownloadFile?fileId=synthetic';
  const context = {
    request: {
      get: async () => ({
        status: () => 200,
        headers: () => ({}),
        url: () => href,
        body: async () => Buffer.alloc(0),
        dispose: async () => {},
      }),
    },
  };
  await assert.rejects(
    () =>
      downloadPdf(
        { evaluate: async () => ({ tooLarge: true, status: 200, url: href }) },
        context,
        href,
      ),
    { code: 'INVALID_DOWNLOAD' },
  );
  await assert.rejects(
    () =>
      downloadPdf(
        { evaluate: async () => ({ tooLarge: false, status: 0, url: href, loginPage: true }) },
        context,
        href,
      ),
    { code: 'SESSION_EXPIRED' },
  );
  await assert.rejects(() => downloadPdf({}, {}, 'https://example.invalid/document.pdf'), {
    code: 'INVALID_DOWNLOAD',
  });
  await assert.rejects(() => downloadPdf({}, {}, href + '&fileId=other'), {
    code: 'INVALID_DOWNLOAD',
  });
});

test('login polling propagates long cooldowns and cancels shorter cooldowns', async () => {
  for (const [status, retryAfter, code] of [
    [429, '120', 'BUPA_RATE_LIMITED'],
    [503, '120', 'BUPA_REQUEST_FAILED'],
    [429, '10', 'CANCELLED'],
  ]) {
    let requests = 0;
    const controller = new AbortController();
    const url = 'https://membersworld.bupaglobal.com/my-claims';
    const page = {
      goto: async () => {},
      url: () => url,
      isClosed: () => false,
      locator: () => ({ count: async () => 0 }),
      evaluate: async () => {
        if (++requests > 1) controller.abort();
        return { status, url, retryAfter };
      },
    };
    await assert.rejects(
      () =>
        fetchHousehold({
          signal: controller.signal,
          launchBrowser: async () => ({
            newContext: async () => ({ newPage: async () => page }),
            close: async () => {},
          }),
          emit: ({ phase }) => {
            if (phase === 'download') controller.abort();
          },
        }),
      (error) => error.code === code,
    );
    assert.equal(requests, 1);
  }
});

test('portal errors distinguish rate limits, server failures and actual expired sessions', () => {
  for (const status of [429, 503]) {
    assert.throws(
      () =>
        validatePortalResponse(
          { status, url: '/login', loginPage: true, retryAfter: '90' },
          'page navigation',
        ),
      { code: status === 429 ? 'BUPA_RATE_LIMITED' : 'BUPA_REQUEST_FAILED', retryAfterMs: 90000 },
    );
  }
  const response = { status: 200, url: 'https://membersworld.bupaglobal.com/api/example' };
  assert.doesNotThrow(() => validatePortalResponse(response, 'claim details'));
  for (const status of [403, 404, 429, 500, 503]) {
    assert.throws(
      () => validatePortalResponse({ ...response, status, retryAfter: '2' }, 'claim details'),
      (error) => {
        assert.equal(error.code, status === 429 ? 'BUPA_RATE_LIMITED' : 'BUPA_REQUEST_FAILED');
        assert.equal(error.retryable, status === 429 || status >= 500);
        assert.equal(error.retryAfterMs, 2000);
        assert.match(error.message, new RegExp(`HTTP ${status}`));
        assert.doesNotMatch(error.message, /session expired|api\/example/i);
        return true;
      },
    );
  }
  for (const change of [
    { status: 401 },
    { status: 302, url: '/sign-in' },
    { url: 'https://example.invalid/authenticate' },
    { loginPage: true },
  ])
    assert.throws(
      () => validatePortalResponse({ ...response, ...change }, 'claim details'),
      (error) => {
        assert.equal(error.code, 'SESSION_EXPIRED');
        assert.equal(error.retryable, false);
        assert.doesNotMatch(error.message, /example.invalid|api\/example/);
        return true;
      },
    );
});

test('retry respects server cooldowns and increases its backoff', async () => {
  const delays = [];
  let calls = 0;
  const result = await retry(
    async () => {
      if (++calls < 4) throw Object.assign(new Error('Temporary failure'), { retryAfterMs: 3000 });
      return 'recovered';
    },
    {
      attempts: 4,
      delayMs: 1000,
      wait: async (ms) => {
        delays.push(ms);
      },
    },
  );
  assert.equal(result, 'recovered');
  assert.deepEqual(delays, [3000, 3000, 4000]);
});

test('long server cooldowns stop without making an early request', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      retry(
        async () => {
          calls++;
          throw Object.assign(new Error('Wait longer'), { retryAfterMs: 61000 });
        },
        {
          wait: async () => {
            assert.fail('Must not wait or retry early');
          },
        },
      ),
    /Wait longer/,
  );
  assert.equal(calls, 1);
});

test('cancelling a cooldown stops retries immediately', async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    () =>
      retry(
        async () => {
          calls++;
          throw Object.assign(new Error('Temporary failure'), { retryAfterMs: 30000 });
        },
        { signal: controller.signal, onRetry: () => controller.abort() },
      ),
    { name: 'AbortError' },
  );
  assert.equal(calls, 1);
});
test('parser recognises supporting document titles but blocks scans and broken statements', () => {
  const raw = folder();
  const p = path.join(raw, 'test_member', REF);
  fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(path.join(p, 'statement_1_document.pdf'), 'fixture');
  for (const text of [
    'Invoice number DEMO-1\nInvoice total 100.00',
    'Example Clinic    Tax Invoice # DEMO-1\nTotal £100.00',
    'Invoice\nService    Qty    Unit Price\nConsultation    1    £100.00',
    'Example Supplier    INVOICE\nTotal (GBP) 100.00',
    'RECEIPT\nTotal amount received with thanks: £100',
    'Order Details\nOrder Summary\nGrand Total: £100.00',
    'Example Shop\nOrder summary\nTotal £100.00',
    'Example Health - Clinic Booking Order #DEMO-1\nTotal £100.00',
    'Your Example order confirmation\nGrand Total £100.00',
    'Order #DEMO-1 confirmed\nTotal £100.00',
    'Example Opticians\nReference No: DEMO-1\nItems    Qty    Price    Total\nTotal: £100.00\nVAT Summary',
  ]) {
    const supporting = parseRawDir({
      rawDir: raw,
      parsedPath: path.join(folder(), 'parsed.json'),
      extractText: () => text,
    });
    assert.equal(supporting.stats.errors.length, 0, text);
    assert.equal(supporting.records[0].stub, true);
  }
  for (const text of [
    '\f',
    'Please upload your invoice for assessment.',
    'Claim statement\nInvoice total £100.00',
    'For Claim\nOrder summary\nTotal £100.00',
    'Claim statement\nYour Example order confirmation\nTotal £100.00',
    'Example Opticians\nReference No: DEMO-1\nTotal: £100.00',
    `For Claim ${REF}\nTotal payment made to you £0.00`,
  ]) {
    const broken = parseRawDir({
      rawDir: raw,
      parsedPath: path.join(folder(), 'parsed.json'),
      extractText: () => text,
    });
    assert.ok(broken.stats.errors.length, text);
  }
});
test('real bundled PDF extraction preserves table amounts', { skip: !pdfAvailable }, () => {
  const p = path.join(folder(), 'synthetic.pdf');
  fs.writeFileSync(p, syntheticPdf(statement()));
  const text = pdfToText(path.resolve('vendor/xpdf/pdftotext.exe'), p);
  const r = parseStatementText(text, 'test_member')[0];
  assert.ok(r);
  assert.equal(r.claimed, '100.0');
  assert.equal(r.paid, '80.0');
  assert.equal(r.warnings.length, 0);
});
test('cancellation after extraction blocks the master merge', { skip: !pdfAvailable }, () => {
  process.env.SCUPA_PDFTOTEXT = path.resolve('vendor/xpdf/pdftotext.exe');
  const directory = path.join(util.RAW, 'test_member', REF);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'statement_1_demo.pdf'), syntheticPdf(statement()));
  approveAssessment(directory, 'statement_1_demo.pdf');
  mergeRecords([record()], { masterPath: util.MASTER, reportsDir: util.REPORTS });
  const before = fs.readFileSync(util.MASTER);
  let steps = 0;
  assert.throws(
    () =>
      reparse({
        checkCancelled: () => {
          if (++steps >= 5) throw Object.assign(new Error('Cancelled'), { code: 'CANCELLED' });
        },
      }),
    (e) => e.code === 'CANCELLED',
  );
  assert.deepEqual(fs.readFileSync(util.MASTER), before);
});

test(
  'unsafe PDF totals keep the master intact and persist useful diagnostics',
  { skip: !pdfAvailable },
  () => {
    process.env.SCUPA_PDFTOTEXT = path.resolve('vendor/xpdf/pdftotext.exe');
    const directory = path.join(util.RAW, 'test_member', REF);
    fs.mkdirSync(directory, { recursive: true });
    const pdf = syntheticPdf(
      statement() + '\nTotal payment made to your healthcare provider    £20.00',
    );
    const file = path.join(directory, 'statement_1_demo.pdf');
    fs.writeFileSync(file, pdf);
    const before = fs.readFileSync(util.MASTER);
    for (const dryRun of [true, false]) {
      assert.equal(reparse({ dryRun }).reviewRequired, 1);
      assert.deepEqual(fs.readFileSync(util.MASTER), before);
      assert.deepEqual(fs.readFileSync(file), pdf);
      assert.ok(archiveHelp().issues.some((issue) => issue.includes('AMBIGUOUS_PAYMENT_TOTAL')));
    }
  },
);

test('name corrections preserve IDs and master data, back up config and require confirmation', () => {
  const before = util.loadConfig();
  const master = fs.existsSync(util.MASTER) ? fs.readFileSync(util.MASTER) : null;
  updateHousehold([
    { id: 'test_member', displayName: 'Corrected Example' },
    { id: 'other_member', displayName: 'Second Person' },
  ]);
  const after = util.loadConfig();
  assert.deepEqual(Object.keys(after.members), Object.keys(before.members));
  assert.equal(after.members.test_member.self, true);
  assert.equal(after.members.test_member.needsConfirmation, true);
  assert.equal(after.members.other_member.needsConfirmation, undefined);
  const backups = fs.readdirSync(path.join(util.DATA, 'household-backups'));
  assert.ok(
    backups.some((file) =>
      fs
        .readFileSync(path.join(util.DATA, 'household-backups', file), 'utf8')
        .includes('Example Person'),
    ),
  );
  if (master) assert.deepEqual(fs.readFileSync(util.MASTER), master);
  for (const edits of [
    [],
    [
      { id: 'new_member', displayName: 'New Person' },
      { id: 'other_member', displayName: 'Second Person' },
    ],
    [
      { id: 'test_member', displayName: 'Same' },
      { id: 'other_member', displayName: 'Same' },
    ],
  ]) {
    assert.throws(
      () => updateHousehold(edits),
      (error) => error.code === 'INVALID_INPUT',
    );
    assert.deepEqual(util.loadConfig(), after);
  }
});
test('recovery refuses active, malformed and guarded locks but releases a dead process lock', () => {
  const lock = path.join(util.DATA, '.scupa-lock');
  const guard = path.join(util.DATA, '.scupa-recovery');
  const release = acquireLock();
  assert.equal(inspectLock().state, 'active');
  assert.throws(recoverLock, (error) => error.code === 'BUSY');
  assert.equal(fs.existsSync(lock), true);
  release();
  fs.writeFileSync(lock, '{}');
  assert.equal(inspectLock().recoverable, false);
  assert.throws(recoverLock, (error) => error.code === 'BUSY');
  fs.writeFileSync(guard, 'interrupted recovery');
  assert.throws(acquireLock, (error) => error.code === 'BUSY');
  assert.throws(recoverLock, (error) => error.code === 'BUSY');
  fs.unlinkSync(guard);
  const child = spawnSync(process.execPath, ['-e', ''], { windowsHide: true });
  assert.equal(child.status, 0);
  fs.writeFileSync(lock, JSON.stringify({ pid: child.pid, startedAt: new Date().toISOString() }));
  assert.equal(inspectLock().state, 'stale');
  fs.mkdirSync(util.RAW, { recursive: true });
  const rawBefore = fs.readdirSync(util.RAW);
  assert.deepEqual(recoverLock(), { recovered: true });
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(fs.readdirSync(util.RAW), rawBefore);
  assert.equal(archiveHelp().lock.state, 'unlocked');
});

test('a live recovery owner prevents another process from replacing its guard', () => {
  const guard = path.join(util.DATA, '.scupa-recovery');
  const owner = path.join(
    util.DATA,
    `.scupa-recovery-${process.pid}-00000000-0000-4000-8000-000000000001`,
  );
  fs.writeFileSync(owner, '');
  fs.mkdirSync(guard);
  try {
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import assert from 'node:assert/strict';
      import { acquireLock, recoverLock } from './src/core/service.js';
      assert.throws(acquireLock, { code: 'BUSY' });
      assert.throws(recoverLock, { code: 'BUSY' });
    `,
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    assert.equal(child.status, 0, child.stderr);
    assert.equal(fs.statSync(guard).isDirectory(), true);
    assert.equal(fs.existsSync(owner), true);
  } finally {
    fs.rmdirSync(guard);
    fs.unlinkSync(owner);
  }
});

test('recovery survives a process exit before and after removing the stale archive lock', () => {
  const lock = path.join(util.DATA, '.scupa-lock');
  const guard = path.join(util.DATA, '.scupa-recovery');
  for (const interruptAfterRemoval of [false, true]) {
    const previous = spawnSync(process.execPath, ['-e', ''], { windowsHide: true });
    assert.equal(previous.status, 0);
    fs.writeFileSync(
      lock,
      JSON.stringify({ pid: previous.pid, startedAt: new Date().toISOString() }),
    );
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import fs from 'node:fs';
      import { recoverLock } from './src/core/service.js';
      const unlinkSync = fs.unlinkSync;
      fs.unlinkSync = (file) => {
        if (!String(file).endsWith('.scupa-lock')) return unlinkSync(file);
        if (${interruptAfterRemoval}) unlinkSync(file);
        process.exit(77);
      };
      recoverLock();
    `,
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    assert.equal(child.status, 77, child.stderr);
    assert.equal(inspectLock().state, 'stale');
    assert.equal(inspectLock().recoverable, true);
    assert.equal(fs.existsSync(lock), !interruptAfterRemoval);
    assert.equal(fs.existsSync(guard), true);
    const release = acquireLock();
    assert.equal(fs.existsSync(guard), false);
    release();
    assert.equal(inspectLock().state, 'unlocked');
  }
});

test('a merge whose journal cannot be saved leaves the previous master intact', () => {
  const options = opts();
  mergeRecords([record()], options);
  const before = fs.readFileSync(options.masterPath);
  const journal = `${options.masterPath}.pending-report.json`;
  fs.mkdirSync(journal);
  assert.throws(() => mergeRecords([record({ ref: OTHER })], options), /previous change report/);
  assert.deepEqual(fs.readFileSync(options.masterPath), before);
});
