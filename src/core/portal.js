import path from 'node:path';
import fs from 'node:fs';

import { launchInstalledBrowser } from './browser.js';
import {
  RAW,
  REPORTS,
  loadConfig,
  saveConfig,
  sinceFromRef,
  ensureDir,
  checkArchivePath,
  atomicWrite,
} from './util.js';
import { loadMaster } from './merge.js';
import { archivePdf, attachmentId, verifyMemberRefs, retry } from './safety.js';
import { ScupaError } from './errors.js';
import { BUPA_ORIGIN } from './model.js';
import { discoverHousehold } from './discovery.js';
import { setup, pendingClaims } from './service.js';
import { downloadProgress } from './download-progress.js';
import { currentClaimFiles, documentHash } from './documents.js';

import {
  portalList,
  check,
  pause,
  selectMember,
  openPortalPage,
  attachments,
  waitForLogin,
  memberSession,
} from './portal-pages.js';
export { portalList, uniqueMemberHref } from './portal-pages.js';
import { downloadPdf } from './download.js';
export { downloadPdf };
import { loadWorkspace } from './workspace.js';
import { refreshQueue, readChecks } from './refresh.js';
const ORIGIN = BUPA_ORIGIN;
function ensureMemberDirectory(memberId) {
  const directory = path.join(RAW, memberId);
  for (const ancestor of [RAW, directory]) {
    if (fs.lstatSync(ancestor, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error('Linked download folders are not supported.');
  }
  ensureDir(directory);
  return directory;
}
/** @param {{claimId: string, recievedDate: string}[]} claims @param {{since: string, archived: ReadonlySet<string>, awaiting?: ReadonlySet<string>, fullRefresh?: boolean}} options */
export function selectClaims(claims, { since, archived, awaiting, fullRefresh = false }) {
  return claims.filter(
    ({ claimId }) =>
      fullRefresh ||
      !archived.has(claimId) ||
      claimId.slice(2, 8) >= since ||
      awaiting?.has(claimId),
  );
}

/** @param {{fullRefresh?: boolean, signal?: AbortSignal, emit?: (event: {phase: string, message: string, current?: number, total?: number}) => void, confirmHousehold?: (names: string[]) => Promise<boolean>, confirmMember?: (member: {memberId: string, displayName: string, claimCount: number}) => Promise<boolean>, launchBrowser?: (options: import("playwright-core").LaunchOptions) => Promise<import("playwright-core").Browser>}} options */
export async function fetchHousehold({
  fullRefresh = false,
  signal,
  emit = () => {},
  confirmHousehold,
  confirmMember,
  launchBrowser = (options) => launchInstalledBrowser(options, { signal }),
}) {
  let cfg = loadConfig();
  if (cfg.baseUrl !== ORIGIN)
    throw new ScupaError('INVALID_CONFIG', 'SCUPA supports Bupa Global MembersWorld only.');
  check(signal);
  const masterRows = loadMaster(undefined, cfg.members);
  const onRetry = (error, delay) =>
    emit({
      phase: 'download',
      message: `Bupa ${error.code === 'BUPA_RATE_LIMITED' ? 'is limiting requests' : 'is temporarily unavailable'}. Waiting ${Math.ceil(delay / 1000)} seconds before retrying…`,
    });
  const browser = await launchBrowser({
    headless: false,
    args: ['--disable-blink-features=AutomationControlled', '--disable-save-password-bubble'],
    timeout: 60000,
  });
  const onAbort = () => {
    browser.close().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    check(signal);
    const context = await browser.newContext({ viewport: null, acceptDownloads: false });
    const page = await context.newPage();
    emit({
      phase: 'login',
      message: fullRefresh
        ? 'Full refresh: sign in to Bupa, including MFA. All available claims will be checked. Keep the browser open.'
        : 'Sign in to Bupa in the browser window, including MFA. Keep it open.',
    });
    await retry(() => openPortalPage(page, ORIGIN + '/my-claims'), { signal, onRetry }).catch(
      (error) => {
        if (error.code === 'BUPA_RATE_LIMITED' || error.code === 'BUPA_REQUEST_FAILED') throw error;
      },
    );
    await waitForLogin(page, signal, onRetry);
    const discovered = !Object.keys(cfg.members).length;
    if (discovered) {
      emit({ phase: 'setup', message: 'Reading your household from Bupa…' });
      const names = await discoverHousehold(page, (href) =>
        retry(() => openPortalPage(page, href), { signal, onRetry }),
      );
      check(signal);
      if (!confirmHousehold)
        throw new ScupaError(
          'HUMAN_ACTION_REQUIRED',
          'Confirm the discovered household in the desktop app.',
        );
      if (!(await confirmHousehold(names)))
        throw new ScupaError('CANCELLED', 'Household discovery cancelled. No household was saved.');
      check(signal);
      setup(names);
      cfg = loadConfig();
    }
    const byMember = Object.create(null);
    const latest = Object.create(null);
    const stubs = Object.create(null);
    for (const row of masterRows) {
      (byMember[row.member] ??= new Set()).add(row.claim_ref);
      if (!latest[row.member] || row.claim_ref > latest[row.member])
        latest[row.member] = row.claim_ref;
      if (/^No statement/i.test(row.status)) (stubs[row.member] ??= new Set()).add(row.claim_ref);
    }
    const summaries = [];
    for (const item of pendingClaims()) (stubs[item.member] ??= new Set()).add(item.claim_ref);
    const recovery = { signIns: 0 };
    const workspace = loadWorkspace();
    for (const [id, member] of Object.entries(cfg.members)) {
      check(signal);
      emit({ phase: 'member', message: `Checking ${member.displayName}…` });
      const { request, setClaims } = memberSession({
        page,
        id,
        member,
        byMember,
        signal,
        onRetry,
        emit,
        recovery,
      });
      // Discovery ends on the dependants overview, where the claims API may
      // return an empty response. Open the actual holder's claims page first.
      if (member.self) await request(() => openPortalPage(page, ORIGIN + '/my-claims'));
      const current = await request(() => portalList(page));
      const alreadySelected =
        byMember[id]?.size && current.some((c) => byMember[id].has(c.claimId));
      // The account holder is not listed among dependant cards. The query-free
      // claims route returns to their profile; child links must retain memberid.
      if (!member.self && !alreadySelected) await request(() => selectMember(page, member));
      const all = await request(() => portalList(page));
      const known = verifyMemberRefs(
        id,
        all.map((c) => c.claimId),
        byMember,
      );
      if (!known || member.needsConfirmation) {
        if (!confirmMember)
          throw new ScupaError(
            'HUMAN_ACTION_REQUIRED',
            'Confirm the selected member in the desktop app before the first import.',
          );
        const accepted = await confirmMember({
          memberId: id,
          displayName: member.displayName,
          claimCount: all.length,
        });
        check(signal);
        if (!accepted) throw new ScupaError('CANCELLED', 'Member verification was cancelled.');
        // Check the snapshot again in case the user changed profiles while reviewing it.
        const after = await request(() => portalList(page));
        if (JSON.stringify(after) !== JSON.stringify(all))
          throw new ScupaError(
            'PROFILE_CHANGED',
            'The claims list changed during confirmation. Start again.',
          );
        verifyMemberRefs(
          id,
          after.map((c) => c.claimId),
          byMember,
        );
        if (member.needsConfirmation) {
          delete member.needsConfirmation;
          saveConfig(cfg);
        }
      }
      // Keep the archive's references separate from the verified portal list used for recovery.
      const archived = byMember[id] ?? new Set();
      setClaims(all);
      byMember[id] = new Set([...archived, ...all.map((c) => c.claimId)]);
      const since = fullRefresh ? '000000' : sinceFromRef(latest[id], 14);

      ensureMemberDirectory(id);
      const checked = readChecks(id);
      const regular = selectClaims(all, { since, archived, awaiting: stubs[id], fullRefresh });
      const selected = refreshQueue(
        all,
        regular,
        masterRows.filter((row) => row.member === id),
        workspace.followUps,
        checked,
      );
      /** @type {{member: string, since: string, exportedAt: string, claims: Array<{claimId: string, recievedDate: string, files: string[]}>}} */
      const manifest = { member: id, since, exportedAt: new Date().toISOString(), claims: [] };
      for (const [index, claim] of selected.entries()) {
        check(signal);
        emit({
          phase: 'download',
          message: `${member.displayName}: claim ${index + 1} of ${selected.length}`,
          current: index + 1,
          total: selected.length,
        });
        const attachmentsFound = await request(() => attachments(page, claim), claim);
        const directory = path.join(ensureMemberDirectory(id), claim.claimId);
        ensureDir(directory);
        if (fs.lstatSync(directory).isSymbolicLink())
          throw new Error('Linked download folders are not supported.');
        const current = path.join(directory, 'current.json');
        let previous;
        try {
          previous = currentClaimFiles(directory);
        } catch {
          throw new ScupaError(
            'PARSE_FAILED',
            'An archived claim has invalid current.json metadata. Recheck saved PDFs for details. The master records have been kept.',
          );
        }
        if (attachmentsFound === null) {
          // A pending statement can be temporary. Keep the last known selection.
          checked[claim.claimId] = new Date().toISOString();
          manifest.claims.push({ ...claim, files: previous });
          continue;
        }
        const saved = [];
        const counts = { statement: 0, supporting: 0, form: 0 };
        const files = attachmentsFound
          .filter((file) => file.kind !== 'form')
          .map((file) => {
            counts[file.kind]++;
            return {
              ...file,
              document: counts[file.kind],
              filename: `${file.kind}_${counts[file.kind]}_${file.label}.pdf`,
            };
          });
        // Links can be session-specific. Refresh all remaining URLs, and only
        // finish this selection if it still describes the same documents.
        const refreshAttachments = async () => {
          const refreshed = await retry(() => attachments(page, claim), { signal, onRetry });
          const latestFiles = refreshed?.filter((file) => file.kind !== 'form');
          if (
            latestFiles?.length !== files.length ||
            files.some(
              (file, i) =>
                file.kind !== latestFiles[i].kind ||
                file.label !== latestFiles[i].label ||
                attachmentId(file.href) !== attachmentId(latestFiles[i].href),
            )
          )
            throw new ScupaError(
              'PROFILE_CHANGED',
              'The claim documents changed after signing in again. Start sync again. Downloaded PDFs have been kept.',
            );
          files.forEach((file, i) => {
            file.href = latestFiles[i].href;
          });
        };
        if (files.length && !fs.existsSync(current)) {
          // Freeze the legacy selection before adding any uncommitted PDFs.
          atomicWrite(
            current,
            JSON.stringify({ schemaVersion: 1, files: previous, legacy: true }, null, 2),
          );
        }
        const progress = downloadProgress(directory, files, {
          lastSync: cfg.lastSync,
          fullRefresh,
        });
        for (const file of files) {
          check(signal);
          const reused = progress.reuse(file);
          if (reused) {
            saved.push(reused);
            emit({
              phase: 'download',
              message: `${member.displayName}: claim ${index + 1} of ${selected.length} — resuming with a verified saved PDF`,
              current: index + 1,
              total: selected.length,
            });
            continue;
          }
          saved.push(
            await request(
              async () => {
                await pause(250);
                check(signal);
                const body = await downloadPdf(page, context, file.href, {
                  onInvalid: (details) => {
                    // A rejected body may contain an SSO token. Retain only typed
                    // metadata in the private archive, never headers or body text.
                    try {
                      ensureDir(REPORTS);
                      const log = path.join(REPORTS, 'download-errors.jsonl');
                      checkArchivePath(log);
                      const stat = fs.lstatSync(log, { throwIfNoEntry: false });
                      if (stat && (!stat.isFile() || stat.nlink !== 1)) return;
                      fs.appendFileSync(
                        log,
                        JSON.stringify({
                          schemaVersion: 1,
                          at: new Date().toISOString(),
                          member: id,
                          claim: claim.claimId,
                          kind: file.kind,
                          document: file.document,
                          ...details,
                        }) + '\n',
                        { mode: 0o600 },
                      );
                    } catch {
                      /* Diagnostics must not replace the download error. */
                    }
                  },
                  onFallback: () =>
                    emit({
                      phase: 'download',
                      message:
                        'Bupa returned an incomplete document. Retrying it through the Bupa browser…',
                    }),
                });
                check(signal);
                const name = archivePdf(directory, file.filename, body);
                progress.save(file, name, body);
                return name;
              },
              claim,
              refreshAttachments,
            ),
          );
        }
        check(signal);
        // Commit only a complete claim download. Older PDFs remain in the archive,
        // but must not override a revision the portal has since restored or removed.
        atomicWrite(
          current,
          JSON.stringify(
            {
              schemaVersion: 1,
              files: saved,
              hashes: Object.fromEntries(
                saved.map((name) => [name, documentHash(path.join(directory, name))]),
              ),
            },
            null,
            2,
          ),
        );
        checked[claim.claimId] = new Date().toISOString();
        manifest.claims.push({ ...claim, files: saved });
      }
      const memberDirectory = ensureMemberDirectory(id);
      atomicWrite(path.join(memberDirectory, 'last-checked.json'), JSON.stringify(checked));
      atomicWrite(path.join(memberDirectory, 'manifest.json'), JSON.stringify(manifest, null, 2));
      summaries.push({ member: id, claims: selected.length });
    }
    return summaries;
  } catch (error) {
    check(signal);
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await browser.close();
  }
}
