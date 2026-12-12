import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import Ajv from 'ajv';
import { API } from '../src/agent.js';
import { REF, OTHER, statement, convertedStatement, syntheticPdf } from './fixtures.js';
import { parseCsv, toCsv } from '../src/core/csv.js';
import { HEADERS } from '../src/core/model.js';
const validate = new Ajv({ strict: true }).compile(API.schemas.responses.parse);
const available = fs.existsSync('vendor/xpdf/pdftotext.exe');
if (process.env.SCUPA_REQUIRE_PDF_TESTS === '1') assert.ok(available);
function fixture() {
  fs.mkdirSync('.cache/tests', { recursive: true });
  const root = fs.mkdtempSync(path.resolve('.cache/tests/partial-'));
  fs.writeFileSync(
    path.join(root, 'household.json'),
    JSON.stringify({
      schemaVersion: 1,
      baseUrl: 'https://membersworld.bupaglobal.com',
      members: {
        first: { displayName: 'Example Person', self: true },
        second: { displayName: 'Second Person' },
      },
      watchlist: [],
    }),
  );
  return root;
}
function pdf(root, member, ref, text) {
  const directory = path.join(root, 'raw', member, ref);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'statement_1_demo.pdf'), syntheticPdf(text));
}
function parse(root, args = []) {
  const result = spawnSync(
    process.execPath,
    ['src/agent.js', 'parse', '--data-dir', root, ...args],
    { encoding: 'utf8', windowsHide: true },
  );
  const value = JSON.parse(result.stdout);
  assert.ok(validate(value), JSON.stringify(validate.errors));
  return value;
}
test(
  'partial imports are schema-valid and unknown amounts do not block another member',
  { skip: !available },
  () => {
    const root = fixture();
    pdf(root, 'first', REF, statement());
    pdf(root, 'second', OTHER, statement({ ref: OTHER }).replace(/Total payment[^\n]+/, ''));
    const result = parse(root);
    assert.equal(result.ok, true);
    assert.equal(result.result.reviewRequired, 1);
    assert.equal(result.result.added, 2);
    assert.equal(result.result.changes.added.find((row) => row.claim_ref === REF).paid, '80.0');
    assert.equal(result.result.changes.added.find((row) => row.claim_ref === OTHER).paid, '');
    const master = path.join(root, 'master', 'claims.csv');
    const before = fs.readFileSync(master);
    const repeated = parse(root, ['--dry-run']);
    assert.equal(repeated.result.added, 0);
    assert.equal(repeated.result.updated, 0);
    assert.deepEqual(fs.readFileSync(master), before);
  },
);
test(
  'conflicting ownership still blocks the entire import even with deferred documents',
  { skip: !available },
  () => {
    const root = fixture();
    pdf(root, 'first', REF, statement());
    pdf(root, 'second', REF, statement().replace(/Total payment[^\n]+/, ''));
    const result = parse(root);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'PARSE_FAILED');
    assert.equal(fs.existsSync(path.join(root, 'master', 'claims.csv')), false);
  },
);

test('padded claim headings keep each invoice with its own claim', { skip: !available }, () => {
  const root = fixture();
  const second = statement({ ref: OTHER, claimed: '200.00', paid: '200.00' })
    .replace('For Claim', 'For  Claim')
    .replace('DEMO-1', 'DEMO-2');
  pdf(root, 'first', REF, statement({ paid: '100.00' }) + '\n' + second);
  const result = parse(root);
  assert.equal(result.ok, true);
  assert.equal(result.result.reviewRequired, 0);
  assert.deepEqual(
    result.result.changes.added.map(({ claim_ref, claimed, paid }) => ({
      claim_ref,
      claimed,
      paid,
    })),
    [
      { claim_ref: REF, claimed: '100.0', paid: '100.0' },
      { claim_ref: OTHER, claimed: '200.0', paid: '200.0' },
    ],
  );
});

test(
  'repeated claim headings retain distinct invoices and defer conflicting assessments',
  { skip: !available },
  () => {
    const root = fixture();
    const second = statement({ claimed: '20.00', paid: '20.00' }).replace('DEMO-1', 'DEMO-2');
    const combined = statement() + '\n' + second;
    pdf(root, 'first', REF, combined);
    const result = parse(root);
    assert.equal(result.ok, true);
    assert.equal(result.result.reviewRequired, 0);
    assert.equal(result.result.added, 1);
    const master = path.join(root, 'master', 'claims.csv');
    const [row] = parseCsv(fs.readFileSync(master, 'utf8'));
    assert.equal(row.invoice, 'DEMO-1; DEMO-2');
    assert.equal(row.claimed, '120.0');
    assert.equal(row.paid, '100.0');
    assert.equal(parse(root).result.updated, 0);
    const before = fs.readFileSync(master);
    for (const conflict of [
      second.replace('DEMO-2', 'DEMO-1'),
      second.replace('to you', 'to your healthcare provider'),
      second.replace('02/01/2000', '09/01/2000'),
      second.replaceAll('£', '€'),
    ]) {
      pdf(root, 'first', REF, statement() + '\n' + conflict);
      const deferred = parse(root);
      assert.equal(deferred.ok, true);
      assert.equal(deferred.result.reviewRequired, 1);
      assert.deepEqual(fs.readFileSync(master), before);
    }
  },
);

test(
  'multi-claim conversion summaries cannot bypass payment validation',
  { skip: !available },
  () => {
    const root = fixture();
    const valid = convertedStatement() + '\n' + statement({ ref: OTHER });
    pdf(root, 'first', REF, valid);
    const result = parse(root);
    assert.equal(result.ok, true);
    assert.equal(result.result.reviewRequired, 0);
    const master = path.join(root, 'master', 'claims.csv');
    const before = fs.readFileSync(master);
    for (const summary of ['GBP 99.00', 'EUR 64.00', 'GBP 64.005']) {
      pdf(root, 'first', REF, valid.replace('GBP 64.00', summary));
      const deferred = parse(root);
      assert.equal(deferred.ok, true);
      assert.ok(deferred.result.reviewRequired > 0);
      assert.equal(deferred.result.updated, 0);
      assert.deepEqual(fs.readFileSync(master), before);
    }
  },
);

test(
  'each claim retains its own header payment date through PDF import and reparse',
  { skip: !available },
  () => {
    const root = fixture();
    const text =
      statement({ date: '02/01/2000' }) + '\n' + statement({ ref: OTHER, date: '09/01/2000' });
    pdf(root, 'first', REF, text);
    const result = parse(root);
    assert.equal(result.ok, true);
    assert.equal(result.result.reviewRequired, 0);
    const master = path.join(root, 'master', 'claims.csv');
    assert.deepEqual(
      parseCsv(fs.readFileSync(master, 'utf8')).map((row) => [row.claim_ref, row.payment_date]),
      [
        [REF, '2000-01-02'],
        [OTHER, '2000-01-09'],
      ],
    );
    const before = fs.readFileSync(master);
    assert.equal(parse(root).result.updated, 0);
    assert.deepEqual(fs.readFileSync(master), before);
  },
);

test(
  'invalid claim headings defer the whole document before invoices can be combined',
  { skip: !available },
  () => {
    const root = fixture();
    const second = statement({ ref: OTHER, claimed: '200.00', paid: '200.00' })
      .replace(OTHER, OTHER + '9')
      .replace('DEMO-1', 'DEMO-2');
    pdf(root, 'first', REF, statement({ paid: '100.00' }) + '\n' + second);
    const result = parse(root);
    assert.equal(result.ok, true);
    assert.equal(result.result.reviewRequired, 1);
    assert.equal(result.result.changes.added[0].paid, '');
  },
);

test(
  'undated replacement clears the payment date in the master, change report and history',
  { skip: !available },
  () => {
    const root = fixture();
    pdf(root, 'first', REF, statement());
    assert.equal(parse(root).result.added, 1);
    const dir = path.join(root, 'raw', 'first', REF);
    const next = 'statement_2_demo.pdf';
    fs.writeFileSync(
      path.join(dir, next),
      syntheticPdf(statement({ paid: '40.00' }).replace(/Payment date:[^\n]+\n/, '')),
    );
    fs.writeFileSync(
      path.join(dir, 'current.json'),
      JSON.stringify({ schemaVersion: 1, files: [next] }),
    );
    const result = parse(root);
    assert.equal(result.result.reviewRequired, 0);
    const [change] = result.result.changes.updated;
    assert.deepEqual(
      change.diffs.find((diff) => diff.field === 'payment_date'),
      {
        field: 'payment_date',
        from: '2000-01-02',
        to: '',
      },
    );
    const [row] = parseCsv(fs.readFileSync(path.join(root, 'master', 'claims.csv'), 'utf8'));
    assert.equal(row.paid, '40.0');
    assert.equal(row.payment_date, '');
    assert.equal(parse(root).result.updated, 0);
    const history = JSON.parse(fs.readFileSync(path.join(root, 'master', 'history.json'), 'utf8'));
    assert.deepEqual(
      history.events.map((event) => [event.paid, event.payment_date]),
      [
        ['80.0', '2000-01-02'],
        ['40.0', ''],
      ],
    );
  },
);

test(
  'a labelled single amount is valid but an ambiguous row cannot overwrite a payment',
  { skip: !available },
  () => {
    const root = fixture();
    const single = statement()
      .replace('01/01/2000', 'Treatment date    Benefit or deduction    Amount (GBP)\n01/01/2000')
      .replace('£100.00    £80.00', '£100.00');
    pdf(root, 'first', REF, single);
    const saved = parse(root);
    assert.equal(saved.result.reviewRequired, 0);
    const [row] = saved.result.changes.added;
    assert.equal(row.claimed, '100.0');
    assert.equal(row.paid, '80.0');
    const master = path.join(root, 'master', 'claims.csv');
    const before = fs.readFileSync(master);
    pdf(root, 'first', REF, statement().replace('£100.00', '       '));
    const deferred = parse(root);
    assert.equal(deferred.result.reviewRequired, 1);
    assert.equal(deferred.result.updated, 0);
    assert.deepEqual(fs.readFileSync(master), before);
  },
);

test(
  'malformed claimed cells and conversion summaries defer only the affected claim',
  { skip: !available },
  () => {
    const texts = [
      statement({ date: '31/02/2000' }),
      statement().replace('01/01/2000', '30/02/2000'),
      statement().replace('£100.00', '       '),
      ...['02/ 01/2000', 'O2/01/2000', ''].map((date) =>
        statement({ claimed: '80.00' }).replace(
          'Total payment',
          date + '    Non Payable Item    £20.00\nTotal payment',
        ),
      ),
      statement().replace(
        'Total payment',
        '01/01/20000    Dental treatment    £25.00    £20.00\nTotal payment',
      ),
      convertedStatement().replaceAll('EUR', 'GBP'),
      ...['£100', '£100.00oops', '100,00', '100.005', 'N/A', '£125.00    £100.00'].map((amount) =>
        statement().replace('£100.00    £80.00', `${amount}    £80.00`),
      ),
      ...[
        'Payment amount    GBP 64.005',
        'Payment   amount    GBP 64.005',
        'Payment amount    GBP €64.00',
      ].map((summary) => convertedStatement().replace('Payment amount    GBP 64.00', summary)),
    ];
    for (const text of texts) {
      const root = fixture();
      pdf(root, 'first', REF, text);
      pdf(root, 'second', OTHER, statement({ ref: OTHER }));
      const result = parse(root);
      assert.equal(result.ok, true);
      assert.equal(result.result.reviewRequired, 1);
      assert.equal(result.result.changes.added.find((row) => row.claim_ref === REF).paid, '');
      assert.equal(result.result.changes.added.find((row) => row.claim_ref === OTHER).paid, '80.0');
    }
  },
);

test(
  'missing assessed amounts and unknown master statuses block unrelated updates',
  { skip: !available },
  () => {
    for (const change of [{ paid: '' }, { claimed: '' }, { status: 'Unexpected status' }]) {
      const root = fixture();
      pdf(root, 'first', REF, statement());
      assert.equal(parse(root).ok, true);
      const master = path.join(root, 'master', 'claims.csv');
      const rows = parseCsv(fs.readFileSync(master, 'utf8'));
      const before = toCsv([{ ...rows[0], ...change }], HEADERS);
      fs.writeFileSync(master, before);
      pdf(root, 'second', OTHER, statement({ ref: OTHER }));
      assert.equal(parse(root).ok, false);
      assert.equal(fs.readFileSync(master, 'utf8'), before);
    }
  },
);

test(
  'files in place of archive directories block unrelated master changes',
  { skip: !available },
  () => {
    for (const parts of [[], ['second'], ['second', OTHER]]) {
      const root = fixture();
      if (parts.length) pdf(root, 'first', REF, statement());
      const file = path.join(root, 'raw', ...parts);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'Synthetic obstruction');
      const result = parse(root);
      assert.equal(result.ok, false);
      assert.equal(result.error.code, 'PARSE_FAILED');
      assert.equal(fs.existsSync(path.join(root, 'master', 'claims.csv')), false);
      assert.equal(fs.readFileSync(file, 'utf8'), 'Synthetic obstruction');
    }
  },
);

test(
  'linked raw and member directories block parsing before external PDFs are read',
  { skip: !available },
  () => {
    for (const level of ['raw', 'member', 'claim']) {
      const root = fixture();
      const external = fixture();
      pdf(external, 'first', REF, statement());
      const parts = level === 'raw' ? [] : level === 'member' ? ['first'] : ['first', REF];
      const destination = path.join(root, 'raw', ...parts);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.symlinkSync(
        path.join(external, 'raw', ...parts),
        destination,
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      const result = parse(root);
      assert.equal(result.ok, false);
      assert.equal(result.error.code, 'PARSE_FAILED');
      assert.equal(fs.existsSync(path.join(root, 'master', 'claims.csv')), false);
    }
  },
);
