import { setTimeout as sleep } from 'node:timers/promises';
import { ScupaError } from './errors.js';
import { BUPA_ORIGIN } from './model.js';
import { memberCardName } from './discovery.js';
import {
  resolveNavigationHref,
  validatePortalResponse,
  retry,
  verifyMemberRefs,
  maintenanceHeading,
  maintenanceError,
  isMaintenanceHtml,
} from './safety.js';
const ORIGIN = BUPA_ORIGIN;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const check = (signal) => {
  if (signal?.aborted)
    throw new ScupaError('CANCELLED', 'Sync cancelled. Downloaded PDFs have been kept.');
};
async function checkMaintenancePage(page) {
  const heading = page.locator('h1:visible, h2:visible, h3:visible, [role="heading"]:visible', {
    hasText: maintenanceHeading,
  });
  if (await heading.count()) throw maintenanceError();
}
async function checkPageSession(page, request) {
  validatePortalResponse(
    {
      status: 200,
      url: page.url(),
      loginPage: (await page.locator('input[type="password"]').count()) > 0,
    },
    request,
  );
}

async function portalHtml(page, endpoint, request) {
  await checkPageSession(page, request);
  // Keep a gap between requests, including claim-details calls. First imports
  // can otherwise send hundreds of requests in a burst.
  await pause(250);
  const response = await page.evaluate(async (endpoint) => {
    const response = await fetch(endpoint, {
      credentials: 'same-origin',
      signal: AbortSignal.timeout(30000),
    });
    const html = response.ok || response.status === 503 ? await response.text() : '';
    return {
      status: response.status,
      url: response.url,
      retryAfter: response.headers.get('retry-after'),
      loginPage: !!new DOMParser()
        .parseFromString(html, 'text/html')
        .querySelector('input[type="password"]'),
      html,
    };
  }, endpoint);
  if (response.html && isMaintenanceHtml(response.html)) throw maintenanceError();
  validatePortalResponse(response, request);
  return response.html;
}

export async function portalList(page) {
  const html = await portalHtml(
    page,
    '/api/sitecore/Plan/GetAllClaimsActivity?months=36',
    'claims list',
  );
  return page.evaluate((html) => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const logout = [...document.querySelectorAll('a[href], button')].some((el) =>
      /log\s*out|sign\s*out/i.test((el.textContent || '') + ' ' + (el.getAttribute('href') || '')),
    );
    const emptyAuthenticated =
      !html.trim() &&
      logout &&
      /\/my-claims\/?$/i.test(location.pathname) &&
      !document.querySelector('input[type="password"]');
    const rows = doc.querySelectorAll('div.claims-data');
    const explicitlyEmpty = [...doc.querySelectorAll('p, div, span')].some((el) =>
      /^(?:you have )?no (?:new |recent )?claims(?: (?:to display|found|available))?[.!]?$/i.test(
        (el.textContent || '').replace(/\s+/g, ' ').trim(),
      ),
    );
    if (
      doc.querySelector('input[type="password"]') ||
      (!rows.length && !emptyAuthenticated && !explicitlyEmpty)
    )
      throw new Error('Bupa returned an unfamiliar claims page. No records have been imported.');
    const claims = new Map();
    for (const row of rows) {
      if (!/^CL\d{12}$/.test(row.id))
        throw new Error('Bupa returned an unexpected claim reference.');
      const date = (row.getAttribute('onclick') || '').match(/'([^']+)'\)/);
      if (!date) throw new Error('Bupa returned a claim without its received date.');
      if (claims.has(row.id) && claims.get(row.id).recievedDate !== date[1])
        throw new Error('Bupa returned conflicting received dates for one claim.');
      claims.set(row.id, { claimId: row.id, recievedDate: date[1] });
    }
    return [...claims.values()];
  }, html);
}
export function uniqueMemberHref(links, name) {
  const norm = (s) =>
    String(s || '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLocaleLowerCase('en-GB');
  const matches = links.filter((a) =>
    a.memberCardTitle != null
      ? norm(memberCardName(a.memberCardTitle)) === norm(name)
      : norm(a.text) === norm(name) || norm(a.title) === norm(name),
  );
  const hrefs = [
    ...new Set(
      matches
        .map((a) => {
          try {
            const url = new URL(a.href, ORIGIN);
            return url.origin === ORIGIN && !a.href.startsWith('#') ? url.href : null;
          } catch {
            return null;
          }
        })
        .filter(Boolean),
    ),
  ];
  if (hrefs.length !== 1)
    throw new ScupaError(
      'MEMBER_NOT_FOUND',
      'The member link could not be identified uniquely. Check the exact portal display name in household.json.',
    );
  return hrefs[0];
}
async function links(page) {
  await checkPageSession(page, 'member navigation');
  return page.evaluate(() =>
    [...document.querySelectorAll('a[href]')].map((a) => ({
      href: a.getAttribute('href'),
      text: a.textContent,
      title: a.getAttribute('title'),
      memberCardTitle: a.matches('.m-card-sum-header')
        ? (a.querySelector('h2.m-card-sum-title')?.textContent ?? '')
        : null,
    })),
  );
}
async function openPortalPage(page, href) {
  const response = await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 30000 });
  if (!response || response.status() === 503 || response.status() < 400)
    await checkMaintenancePage(page);
  // Navigation can be rate-limited independently of the claims API. Successful
  // redirects remain available for the human to complete login and MFA.
  if (response && response.status() >= 400)
    validatePortalResponse(
      {
        status: response.status(),
        url: response.url(),
        retryAfter: response.headers()['retry-after'],
      },
      'page navigation',
    );
}
/** @param {string | null} [memberId] */
async function navigate(page, needle, memberId = null) {
  const href = resolveNavigationHref(await links(page), needle, ORIGIN, memberId);
  if (!href)
    throw new ScupaError(
      'PORTAL_CHANGED',
      'Bupa navigation has changed. No claims have been imported.',
    );
  await openPortalPage(page, new URL(href, ORIGIN).href);
  await pause(800);
}
async function selectMember(page, member) {
  await openPortalPage(page, ORIGIN + '/my-claims');
  await navigate(page, '/plan');
  const overview = resolveNavigationHref(await links(page), '/plan/dependants', ORIGIN);
  if (overview) {
    await openPortalPage(page, new URL(overview, ORIGIN).href);
    await pause(800);
  }
  const memberHref = uniqueMemberHref(await links(page), member.displayName);
  const ids = [...new URL(memberHref).searchParams].filter(([key]) => /^memberid$/i.test(key));
  if (ids.length > 1 || (ids.length === 1 && !ids[0][1]))
    throw new ScupaError('PORTAL_CHANGED', 'Bupa returned an ambiguous member link.');
  await openPortalPage(page, memberHref);
  await pause(800);
  // Global desktop/mobile claims links return to the holder. Use the claims
  // link carrying the ID from the uniquely identified dependant card instead.
  // Older path-based member links retain their server-side selection behavior.
  await navigate(page, '/my-claims', ids[0]?.[1] ?? null);
}
async function attachments(page, claim) {
  const html = await portalHtml(
    page,
    '/api/sitecore/Plan/GetClaimDetails?' + new URLSearchParams(claim),
    'claim details',
  );
  const readDetails = ({ html, claimId }) => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const references =
      doc.body.textContent?.matchAll(/\bClaim\s+reference\s*[:#]?\s*(CL\d{12})(?!\d)/gi) || [];
    for (const match of references) if (match[1].toUpperCase() !== claimId) return undefined;
    const result = new Map();
    for (const a of doc.querySelectorAll('a[href*="/api/sitecore/Plan/DownloadFile"]')) {
      const url = new URL(a.getAttribute('href') || '', location.origin);
      if (
        url.origin !== location.origin ||
        !url.searchParams.get('fileId') ||
        [...url.searchParams.keys()].filter((key) => /^fileId$/i.test(key)).length !== 1
      )
        throw new Error('Unexpected document link.');
      const key = url.searchParams.get('fileId');
      const tag = a.getAttribute('data-analytics-link') || '';
      let kind = tag.includes('bupa-statement')
        ? 'statement'
        : tag.includes('claim-form')
          ? 'form'
          : 'supporting';
      const label =
        (a.textContent || 'document')
          .replace(/\s*PDF\s*[\d.]+\s*[km]b\s*$/i, '')
          .trim()
          .replace(/[^A-Za-z0-9._-]+/g, '_')
          .slice(0, 60) || 'document';
      if (/invoice|receipt/i.test(label)) kind = 'supporting';
      if (result.has(key)) {
        if (result.get(key).kind !== kind) return undefined;
        continue;
      }
      result.set(key, { href: url.href, kind, label });
    }
    if (result.size) return [...result.values()];

    const text = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();
    const headings = [...doc.querySelectorAll('h2')].map(text);
    const paragraphs = [...doc.querySelectorAll('p')].map(text);
    // Bupa can accept a claim for payment before it publishes the statement.
    if (
      doc.body.textContent?.match(/CL\d{12}(?!\d)/g)?.includes(claimId) &&
      headings.some((heading) => /^claim documents$/i.test(heading)) &&
      headings.some((heading) => /^your claim statement will be\b/i.test(heading)) &&
      paragraphs.some((paragraph) => /^unavailable$/i.test(paragraph)) &&
      paragraphs.some((paragraph) => /^please check back later[.!]?$/i.test(paragraph))
    )
      return null;

    const explicitlyEmpty = [...doc.querySelectorAll('p, div, span')].some((el) =>
      /^(?:claim details:\s*)?no (?:attachments|documents)(?: (?:available|found|to display))?[.!]?$/i.test(
        text(el),
      ),
    );
    if (explicitlyEmpty) return [];
    return undefined;
  };
  const details = await page.evaluate(readDetails, { html, claimId: claim.claimId });
  if (details === undefined)
    throw Object.assign(
      new ScupaError(
        'PORTAL_CHANGED',
        'Bupa returned unfamiliar claim details. Sync stopped before merging claims.',
      ),
      { retryable: false },
    );
  return details;
}

async function waitForLogin(page, signal, onRetry) {
  const deadline = Date.now() + 10 * 60 * 1000;
  while (Date.now() < deadline) {
    check(signal);
    if (page.isClosed())
      throw new ScupaError(
        'BROWSER_CLOSED',
        'The Bupa browser was closed. Start sync again and keep it open.',
      );
    try {
      // The browser may have redirected after the initial navigation, including during MFA.
      await checkMaintenancePage(page);
      if (new URL(page.url()).origin === ORIGIN) {
        await retry(() => portalList(page), { attempts: 4, delayMs: 2000, signal, onRetry });
        return;
      }
    } catch (error) {
      check(signal);
      if (error instanceof ScupaError && error.code !== 'SESSION_EXPIRED') throw error;
      /* Login and MFA are performed by the human. */
    }
    await sleep(2500, undefined, { signal });
  }
  throw new ScupaError('LOGIN_TIMEOUT', 'Login timed out after 10 minutes. Start sync again.');
}

export function memberSession({ page, id, member, byMember, signal, onRetry, emit, recovery }) {
  // Selection, verification and confirmation can expire just like downloads.
  // Always restore and verify this member before retrying any operation.
  /** @type {Map<string, string>} */
  let verifiedClaims;
  const verifyClaim = (claim) => {
    if (claim && verifiedClaims.get(claim.claimId) !== claim.recievedDate)
      throw new ScupaError(
        'PROFILE_CHANGED',
        'The claims list changed after signing in again. Start sync again. Downloaded PDFs have been kept.',
      );
  };
  /** @template T @param {() => Promise<T>} operation
   * @param {{claimId: string, recievedDate: string} | null} [claim]
   * @param {() => Promise<void>} [refreshAttachments] */
  const request = async (operation, claim = null, refreshAttachments) => {
    verifyClaim(claim);
    const attempt = () =>
      retry(operation, {
        attempts: 4,
        delayMs: 2000,
        signal,
        onRetry,
      });
    try {
      return await attempt();
    } catch (error) {
      if (error.code !== 'SESSION_EXPIRED' || recovery.signIns >= 2) throw error;
      recovery.signIns++;
      emit({
        phase: 'login',
        message:
          'Bupa signed you out. Sign in again, including MFA, in the same browser. Sync will resume after your member is verified.',
      });
      check(signal);
      await retry(() => openPortalPage(page, ORIGIN + '/my-claims'), { signal, onRetry }).catch(
        (error) => {
          if (error.code !== 'SESSION_EXPIRED') throw error;
        },
      );
      await waitForLogin(page, signal, onRetry);
      if (!member.self) await retry(() => selectMember(page, member), { signal, onRetry });
      const resumed = await retry(() => portalList(page), { signal, onRetry });
      verifyMemberRefs(
        id,
        resumed.map((c) => c.claimId),
        byMember,
      );
      verifiedClaims = new Map(resumed.map((c) => [c.claimId, c.recievedDate]));
      verifyClaim(claim);
      check(signal);
      await refreshAttachments?.();
      return await attempt();
    }
  };
  return {
    request,
    setClaims(claims) {
      verifiedClaims = new Map(claims.map((c) => [c.claimId, c.recievedDate]));
    },
  };
}
export { check, pause, selectMember, openPortalPage, attachments, waitForLogin };
