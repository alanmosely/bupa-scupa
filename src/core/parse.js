import fs from 'node:fs';
import path from 'node:path';
import { CLAIM_STATUS, HEADERS } from './model.js';
import {
  currentClaimFiles,
  documentReviews,
  documentHash,
  hasSupportingReview,
} from './documents.js';
import { ARCHIVE, loadConfig, refToDate, atomicWrite } from './util.js';
import { findPdftotext, pdfToText } from './extract.js';
import { parseStatementText, CLAIM_HEADING } from './statements.js';
import { selectAssessments } from './assessments.js';
export { pdfToText, parseStatementText };
/** @param {{archive?:typeof ARCHIVE,rawDir?: string, parsedPath?: string, extractText?: (file: string) => string, checkCancelled?: () => void}} [options] */
export function parseRawDir({
  archive = ARCHIVE,
  rawDir = archive.raw,
  parsedPath = archive.parsed,
  extractText,
  checkCancelled = () => {},
} = {}) {
  const cfg = loadConfig(archive);
  const bin = extractText ? null : findPdftotext();
  const readText = extractText || ((file) => pdfToText(bin, file));
  const records = [];
  const documents = [];
  const fatalErrors = [];
  const pending = new Map();
  const defer = (member, claimRef) =>
    pending.set(`${member}/${claimRef}`, { member, claim_ref: claimRef });
  // Bounded per-run cache. Never trust persisted diagnostic text or a prior approval.
  const cachedText = new Map();
  const extraction = new Map();
  let cacheSize = 0;
  const readerKey = 'statement-v1:' + bin + ':';
  /** @type {{statements: number, duplicates: number, stubs: number, errors: string[]}} */
  const stats = { statements: 0, duplicates: 0, stubs: 0, errors: [] };

  if (!fs.existsSync(rawDir))
    throw new Error(`nothing to parse: ${rawDir} does not exist — run fetch first`);
  const archiveDirectory = (directory, label, required = true) => {
    const stat = fs.lstatSync(directory);
    if (stat.isSymbolicLink() || (required && !stat.isDirectory())) {
      const message =
        label +
        (stat.isSymbolicLink()
          ? ': linked archive directories are not supported — refusing to merge'
          : ': expected an archive directory — refusing to merge');
      stats.errors.push(message);
      fatalErrors.push(message);
      return false;
    }
    return stat.isDirectory();
  };
  for (const member of archiveDirectory(rawDir, 'raw') ? fs.readdirSync(rawDir) : []) {
    checkCancelled();
    const memberDir = path.join(rawDir, member);
    if (!archiveDirectory(memberDir, member, Object.hasOwn(cfg.members, member))) continue;
    if (!Object.hasOwn(cfg.members, member)) {
      stats.errors.push(`Unknown member archive directory: ${member}`);
      fatalErrors.push(stats.errors.at(-1));
      continue;
    }
    for (const claimId of fs.readdirSync(memberDir)) {
      checkCancelled();
      const claimDir = path.join(memberDir, claimId);
      if (!/^CL\d{12}$/.test(claimId) || !archiveDirectory(claimDir, `${member}/${claimId}`))
        continue;
      let currentFiles, reviews;
      try {
        currentFiles = currentClaimFiles(claimDir, true);
        reviews = documentReviews(claimDir);
      } catch (error) {
        stats.errors.push(`${member}/${claimId}: ${error.message} — refusing to merge`);
        fatalErrors.push(stats.errors.at(-1));
        continue;
      }
      // Portal tags supporting invoices as statements too — exclude them by label
      // Without a selection, consider all revisions and defer ambiguous assessments.
      const statements = currentFiles
        .filter((f) => /^statement_\d+_/i.test(f) && !/invoice|receipt/i.test(f))
        .sort();
      const perRef = new Set();
      const supportingStatements = new Set();
      for (const f of statements) {
        checkCancelled();
        let text, sha256;
        try {
          const absolute = path.join(claimDir, f);
          sha256 = documentHash(absolute);
          const key = readerKey + sha256;
          text = extraction.get(key);
          if (text === undefined) {
            text = readText(absolute);
            if (documentHash(absolute) !== sha256)
              throw new Error('Statement changed during extraction.');
            if (cacheSize + text.length <= 16000000) {
              cacheSize += text.length;
              extraction.set(key, text);
            }
          }
        } catch (e) {
          stats.errors.push(`${member}/${claimId}/${f}: ${e.message}`);
          defer(member, claimId);
          continue;
        }
        const hash = `${member}:${sha256}`;
        let parsed = cachedText.get(hash);
        if (parsed) {
          if (parsed.length) stats.duplicates++;
        } else {
          parsed = parseStatementText(text, member);
          cachedText.set(hash, parsed);
          if (parsed.length) stats.statements++;
        }
        // Supporting documents can have opaque labels and the portal's statement tag.
        // Titles are evidence; scans require a review bound to the PDF's contents.
        const supportingTitle =
          /(?:^|\n|[ \t]{2,})[ \t]*(?:(?:tax[ \t]+)?invoice\b|receipt\b|order[ \t]+(?:summary|details|confirmation)\b)|\b(?:your\s+\w+\s+order confirmation|clinic booking order\s*#|order\s*#\S+\s+confirmed)\b/i;
        const statementMarker =
          /\b(?:For\s+Claim|(?:claim|payment)\s+(?:statement|summary)|Total\s+payment\s+made)\b/i;
        const standardAssessment =
          /\bBupa\s+Global\b/i.test(text.slice(0, 12000)) &&
          /\b(?:Bupa\s+Insurance\s+Limited|bupaglobal\.com)\b/i.test(text) &&
          !supportingTitle.test(text.slice(0, Math.max(0, text.search(/For\s+Claim/i))));
        if (parsed.length || !text.trim()) {
          const reviewedSupporting = !text.trim() && hasSupportingReview(reviews, sha256);
          const needsConfirmation =
            parsed.length > 0 && !standardAssessment && reviews.assessments[f]?.sha256 !== sha256;
          documents.push({
            file: `${member}/${claimId}/${f}`,
            sha256,
            claimRefs: [...new Set(parsed.map((record) => record.claim_ref))],
            readable: !!text.trim(),
            needsConfirmation,
            automatic: standardAssessment,
            needsAttention:
              needsConfirmation ||
              parsed.some((rec) => rec.errors.length) ||
              (!text.trim() && !reviewedSupporting),
          });
          if (reviewedSupporting) supportingStatements.add(f);
          // Routine Bupa layouts import automatically. Unfamiliar documents still
          // need a decision bound to their own bytes, independent of cached text.
          if (needsConfirmation)
            parsed = parsed.map((rec) => ({
              ...rec,
              errors: [
                ...rec.errors,
                {
                  code: 'UNREVIEWED_ASSESSMENT',
                  message: 'confirm this PDF is a Bupa assessment in Archive help before importing',
                },
              ],
            }));
        }
        const tillReceipt =
          /\bReference No\s*:/i.test(text) &&
          /\bItems\s+Qty\s+Price\s+Total\b/i.test(text) &&
          /\bVAT Summary\b/i.test(text) &&
          /\bTotal\s*:\s*[£€]?\d[\d,]*\.\d{2}/i.test(text);
        if (
          !parsed.length &&
          (supportingTitle.test(text) || tillReceipt) &&
          !statementMarker.test(text)
        ) {
          supportingStatements.add(f);
        }
        if (!parsed.length && !supportingStatements.has(f)) {
          if (text.trim())
            documents.push({
              file: `${member}/${claimId}/${f}`,
              sha256,
              readable: true,
              needsConfirmation: false,
              automatic: false,
              needsAttention: true,
            });
          stats.errors.push(
            `${member}/${claimId}/${f}: statement format is not recognised — refusing to merge`,
          );
          defer(member, claimId);
          for (const match of text.matchAll(CLAIM_HEADING)) defer(member, match[1].toUpperCase());
        }
        if (parsed.some((rec) => rec.errors.length)) {
          defer(member, claimId);
          for (const rec of parsed) defer(member, rec.claim_ref);
        }
        for (const original of parsed) {
          const rec = {
            ...original,
            warnings: [...original.warnings],
            source: {
              file: `${member}/${claimId}/${f}`,
              sha256,
            },
          };
          for (const error of rec.errors) {
            stats.errors.push(
              `${member}/${claimId}/${f}: ${rec.claim_ref} [${error.code}]: ${error.message}`,
            );
          }
          perRef.add(rec.claim_ref);
          records.push(rec);
        }
      }

      if (!perRef.has(claimId)) {
        stats.stubs++;
        records.push({
          member,
          claim_ref: claimId,
          received_date: refToDate(claimId),
          treatment_date: '',
          currency: '',
          claimed: '',
          paid_currency: '',
          paid: '',
          status: CLAIM_STATUS.awaiting,
          paid_to: '',
          benefit_categories: '',
          is_dental: '',
          provider: '',
          payment_date: '',
          notes: 'no statement in portal yet',
          invoice: '',
          errors: [],
          files: currentFiles,
          warnings: [
            statements.length && !statements.every((f) => supportingStatements.has(f))
              ? 'statement file(s) present but none parseable for this ref — check manually'
              : currentFiles.length
                ? 'only invoice/supporting files in portal — not yet assessed'
                : 'claim has no attachments',
          ],
          stub: true,
        });
      }
    }
  }

  const out = selectAssessments(records, { fatalErrors, stats, defer, documents }).filter(
    (record) => !pending.has(`${record.member}/${record.claim_ref}`),
  );
  for (const item of pending.values())
    out.push({
      ...Object.fromEntries(HEADERS.map((field) => [field, ''])),
      ...item,
      received_date: refToDate(item.claim_ref),
      status: CLAIM_STATUS.awaiting,
      notes: 'Statement needs attention — payment amounts have not been imported',
      errors: [],
      warnings: ['Statement needs attention in Archive help'],
      stub: true,
    });
  stats.stubs = out.filter((record) => record.stub).length;
  checkCancelled();
  atomicWrite(
    parsedPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        stats,
        records: out.map(({ source: _source, ...record }) => record),
        documents,
        pending: [...pending.values()],
        fatalErrors,
      },
      null,
      1,
    ),
    archive,
  );
  return { records: out, stats, pending: [...pending.values()], fatalErrors };
}
