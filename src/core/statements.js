import { CLAIM_STATUS } from './model.js';
import { validDate } from './claims.js';
import { refToDate, ddmmyyyyToIso } from './util.js';
import { parseMoney, fmtMoney, minorUnits, addUnits } from './money.js';
const AMOUNT_CELL = /^-?[£€]?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}$/;
// Detect date-shaped rows before requiring an exact calendar date. A typo
// in one row must not leave a plausible subtotal from the other rows.
const DATED_ROW = /^\s*\d+\s*[/.-]\s*\d+\s*[/.-]\s*\d+/;
const ORPHAN_AMOUNT = /(?:^|\s{2,})(?:[£€]\s*)?\d[\d,]*\.\d{2}\s*$/;
const SINGLE_AMOUNT_HEADER =
  /^\s*Treatment\s+date\s+Benefit\s+or\s+deduction\s+(?:Amount(?:\s+claimed)?|Claimed)(?:\s*\((?:GBP|EUR)\))?\s*$/i;
const GROSS_HEADING = /\bAmount\s+excl\./i;
const compactAmount = (value) => value.replace(/([£€])[ \t]+(?=\d)/g, '$1');
const DUP_WORDING =
  /(?:won't pay this cost because we've\s+reviewed it before|we've reviewed this cost\s+before)/i;
const NOT_LIABLE = /member is not liable to pay for the shortfall/i;
const REASON_LINE = /unable to pay|won't pay|we cannot pay|cancelled\s*\/\s*rejected/i;
const LIMIT_REASON = /paid the maximum allowed|adjusted this claim to reduce/i;
const INVOICE_HEADING = /^\s*For\s+treatment\s+at\s+([\s\S]+?)\s*\(provider\s+invoice\s+([^)]+)\)/i;
const ADJUSTMENT_TOTAL = /Total\s+adjustment\s+payment\s+made\b/gi;
export const CLAIM_HEADING = /\bFor\s+Claim\s+(CL\d{12})\b/gi;
const PAYMENT_DATE =
  /\b(?:payment\s+date|date\s+of\s+payment|paid(?:\s+to\s+you)?\s+on)[:\s]*(\d+(?:[./-]\d+)+[a-z]*)/gi;
const matchesCurrency = (amount, currency) =>
  (!amount.includes('£') || currency === 'GBP') && (!amount.includes('€') || currency === 'EUR');

function conversionPaymentAgrees(text, currency, paid) {
  return text
    .split(/\r?\n/)
    .filter((line) => /^\s*Payment\s+amount\b/i.test(line))
    .every((line) => {
      const payment = /^\s*Payment\s+amount\s+(GBP|EUR)\s+(.+?)\s*$/i.exec(line);
      return (
        payment &&
        payment[1].toUpperCase() === currency &&
        AMOUNT_CELL.test(payment[2]) &&
        matchesCurrency(payment[2], currency) &&
        parseMoney(payment[2]) === paid
      );
    });
}

function statementCurrencies(header, segment, errors) {
  const evidence = header + '\n' + segment;
  const codes = new Set(
    evidence
      .match(/\b(?:GBP|EUR|USD|CHF|HKD|AED|SGD|AUD|CAD|JPY|CNY|NZD)\b/gi)
      ?.map((s) => s.toUpperCase()) || [],
  );
  for (const match of evidence.matchAll(/\bcurrency(?:\s+code)?\s*[:=]?\s*([A-Z]{3})\b/gi))
    codes.add(match[1].toUpperCase());
  for (const match of evidence.matchAll(/\bAmount\s*\(([A-Z]{3})\)/gi))
    codes.add(match[1].toUpperCase());
  if (evidence.includes('£')) codes.add('GBP');
  if (evidence.includes('€')) codes.add('EUR');
  // A bare dollar or yen sign cannot identify a particular currency safely.
  if (
    [...evidence.matchAll(/\p{Sc}/gu)].some(([symbol]) => !['£', '€'].includes(symbol)) ||
    [...codes].some((code) => !['GBP', 'EUR'].includes(code))
  ) {
    errors.push({
      code: 'UNSUPPORTED_CURRENCY',
      message: 'unsupported statement currency — review manually',
    });
    return null;
  }
  // A two-currency layout with a missing or repeated currency label must
  // never be read as an ordinary single-currency benefit table.
  const tableHeaders = segment
    .split(/\r?\n/)
    .filter((line) => /^\s*Treatment\s+date\s+Benefit\s+or\s+deduction\b/i.test(line));
  const conversionLayout =
    tableHeaders.some((line) => /\bAmount\b.*\bAmount\b/i.test(line.replace(GROSS_HEADING, ''))) ||
    /\b(?:we\s+have\s+converted\s+your\s+claim|how\s+we\s+calculate\s+the\s+currency\s+conversion)\b/i.test(
      segment,
    );
  if (codes.size === 1 && !conversionLayout) {
    const currency = [...codes][0];
    return { claimed: currency, paid: currency, columns: 0 };
  }
  // Only a labelled conversion table establishes which currency belongs to each
  // amount. Two currency names elsewhere in a document are not enough.
  const tables = tableHeaders.map((line) =>
    /^\s*Treatment\s+date\s+Benefit\s+or\s+deduction\s+(tax\s*\/\s*discount\s+)?Amount\s*\((GBP|EUR)\)\s+Amount\s*\((GBP|EUR)\)\s*$/i.exec(
      line,
    ),
  );
  const first = tables[0];
  if (
    codes.size === 2 &&
    first &&
    first[2].toUpperCase() !== first[3].toUpperCase() &&
    tables.every(
      (table) =>
        table &&
        table[2].toUpperCase() === first[2].toUpperCase() &&
        table[3].toUpperCase() === first[3].toUpperCase() &&
        !!table[1] === !!first[1],
    )
  ) {
    return {
      claimed: first[2].toUpperCase(),
      paid: first[3].toUpperCase(),
      columns: first[1] ? 3 : 2,
    };
  }
  errors.push({
    code: codes.size ? 'AMBIGUOUS_CURRENCY' : 'MISSING_CURRENCY',
    message: (codes.size ? 'ambiguous' : 'missing') + ' statement currency — review manually',
  });
  return null;
}

const normQuotes = (s) => s.replace(/[\u2018\u2019\u02BC]/g, "'").replace(/[\u201C\u201D]/g, '"');

function findTotalLine(text) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*Total\s+payment\s+made\s+to\s+(you\b|your\s+healthcare(?:\s+provider)?\b)/i.exec(
      lines[i],
    );
    if (!m) continue;
    let line = lines[i].slice(m[0].length);
    if (/your healthcare$/i.test(m[1].replace(/\s+/g, ' '))) {
      const provider = /^\s*provider\b/i.exec(lines[i + 1] || '');
      if (!provider) continue;
      line += ' ' + lines[i + 1].slice(provider[0].length);
    }
    const amounts = compactAmount(line.trim().replace(/^:\s*/, ''))
      .trim()
      .split(/[ \t]+/);
    if (!amounts.every((amount) => AMOUNT_CELL.test(amount))) continue;
    const values = amounts.map(parseMoney);
    if (values.some((value) => !Number.isSafeInteger(value))) continue;
    return {
      paidTo: /healthcare/i.test(m[1]) ? 'provider' : 'you',
      // A table total may include claimed and deducted columns before payment.
      paid: values[values.length - 1],
      amounts: values,
      cells: amounts,
    };
  }
  return null;
}

function paymentDates(text) {
  return [...new Set([...text.matchAll(PAYMENT_DATE)].map((m) => ddmmyyyyToIso(m[1])))];
}

export function parseStatementText(rawText, member) {
  const text = normQuotes(rawText);
  const marks = [...text.matchAll(CLAIM_HEADING)].map((match) => ({
    ref: match[1].toUpperCase(),
    idx: match.index,
  }));
  if (!marks.length) return [];
  const invalidHeading = [...text.matchAll(/\bFor\s+Claim\b/gi)].length !== marks.length;

  // Header dates precede their claim heading. Move the next header out of the
  // preceding claim, while retaining layouts with a single shared footer date.
  const headerDates = paymentDates(text.slice(0, marks[0].idx)).length > 0;
  const starts = marks.map((mark, index) => {
    if (!index) return 0;
    const previous = marks[index - 1].idx;
    const between = text.slice(previous, mark.idx);
    const date = [...between.matchAll(PAYMENT_DATE)].at(-1);
    return headerDates &&
      date &&
      !/For\s+treatment|Total\s+(?:adjustment\s+)?payment/i.test(between.slice(date.index))
      ? previous + date.index
      : mark.idx;
  });
  const sharedDates = paymentDates(text);
  const records = [];
  let paymentGroup = [];
  for (let i = 0; i < marks.length; i++) {
    const seg = text.slice(starts[i], starts[i + 1]);
    const record = parseClaimSegment(seg, marks[i].ref, member, text, marks.length);
    const dates = paymentDates(seg);
    record.payment_date = dates[0] || (sharedDates.length === 1 ? sharedDates[0] : '');
    if (dates.some((date) => !date || !validDate(date)))
      record.errors.push({
        code: 'INVALID_PAYMENT_DATE',
        message: 'invalid payment date — review manually',
      });
    if (dates.length > 1)
      record.errors.push({
        code: 'AMBIGUOUS_PAYMENT_DATE',
        message: 'conflicting payment dates for one assessment — review manually',
      });
    if (invalidHeading)
      record.errors.push({
        code: 'INVALID_CLAIM_REFERENCE',
        message: 'a claim heading has an invalid reference — review the whole statement',
      });
    records.push(record);
    if (record.currency !== record.paid_currency) paymentGroup.push(record);
    if (/^\s*Payment\s+amount\b/im.test(seg)) {
      // A summary covers converted claims since the previous summary. This supports
      // both per-claim conversions and one combined payment after several claims.
      const currency = paymentGroup[0]?.paid_currency;
      const paid = paymentGroup.some((row) => !row.paid)
        ? NaN
        : paymentGroup.reduce((sum, r) => addUnits(sum, minorUnits(r.paid)), 0);
      if (
        paymentGroup.length &&
        (!paymentGroup.every((r) => r.paid_currency === currency) ||
          !conversionPaymentAgrees(seg, currency, paid))
      )
        for (const r of paymentGroup)
          r.errors.push({
            code: 'INVALID_CONVERSION_TOTAL',
            message: 'conversion payment disagrees with the covered claim totals — review manually',
          });
      paymentGroup = [];
    }
  }
  const byRef = new Map();
  for (const record of records) {
    const invoices = byRef.get(record.claim_ref) || [];
    invoices.push(record);
    byRef.set(record.claim_ref, invoices);
  }
  return [...byRef.values()].map((invoices) => {
    if (invoices.length === 1) return invoices[0];
    const record = combineInvoices(invoices);
    if (new Set(invoices.map((r) => r.payment_date)).size > 1)
      record.errors.push({
        code: 'AMBIGUOUS_PAYMENT_DATE',
        message: 'repeated claim headings have different payment dates — review manually',
      });
    return record;
  });
}

function currentAssessment(segment, errors, previousInvoices) {
  const invoiceMarks = [...segment.matchAll(/For\s+treatment\s+at\s+/gi)];
  const prefix = segment.slice(0, invoiceMarks[0]?.index);
  const prefixAdjustments = [...prefix.matchAll(ADJUSTMENT_TOTAL)];
  const current = [];
  if (prefixAdjustments.length === 1 && invoiceMarks.length) {
    const afterAdjustment = prefix.slice(prefixAdjustments[0].index).replace(/^[^\n]*/, '');
    current.push(afterAdjustment);
  } else if (!prefixAdjustments.length) {
    current.push(prefix);
  }

  const blocks = invoiceMarks.map((mark, index) =>
    segment.slice(mark.index, invoiceMarks[index + 1]?.index),
  );
  // Each historical invoice must be followed by its own final assessment.
  // Discard an adjustment only when both headings identify the same invoice.
  let missingAssessment =
    prefixAdjustments.length > 1 || (!!prefixAdjustments.length && !blocks.length);
  for (const [index, block] of blocks.entries()) {
    const adjustments = [...block.matchAll(ADJUSTMENT_TOTAL)];
    if (!adjustments.length) {
      current.push(block);
      continue;
    }
    const previous = INVOICE_HEADING.exec(block);
    const nextBlock = blocks[index + 1] || '';
    const next = INVOICE_HEADING.exec(nextBlock);
    if (
      adjustments.length !== 1 ||
      !previous ||
      !next ||
      previous
        .slice(1)
        .some(
          (value, field) =>
            value.replace(/\s+/g, ' ').trim() !== next[field + 1].replace(/\s+/g, ' ').trim(),
        ) ||
      /Total\s+payment\s+made\s+to/i.test(block) ||
      [...nextBlock.matchAll(ADJUSTMENT_TOTAL)].length ||
      !findTotalLine(nextBlock)
    ) {
      missingAssessment = true;
    } else {
      previousInvoices.set(next[2].replace(/\s+/g, ' ').trim(), block);
    }
  }
  if (missingAssessment)
    errors.push({
      code: 'MISSING_ASSESSMENT',
      message: 'current assessment not found after adjustment',
    });
  return current.join('');
}

function combineInvoices(invoices, errors = []) {
  const first = invoices[0];
  const compatible = invoices.every(
    (invoice) =>
      invoice.invoice &&
      invoice.currency === first.currency &&
      invoice.paid_currency === first.paid_currency &&
      invoice.paid_to === first.paid_to,
  );
  const invoiceNumbers = invoices.flatMap((invoice) => invoice.invoice.split('; '));
  const unique = new Set(invoiceNumbers).size === invoiceNumbers.length;
  const invoiceErrors = invoices.flatMap((invoice) => invoice.errors);
  if (!compatible || !unique)
    invoiceErrors.push({
      code: 'AMBIGUOUS_INVOICES',
      message: 'invoice identities, currencies or payment recipients conflict — review manually',
    });
  const sum = (items, field) =>
    items.some((i) => !i[field])
      ? ''
      : fmtMoney(items.reduce((total, invoice) => addUnits(total, minorUnits(invoice[field])), 0));
  const paidInvoices = invoices.filter((invoice) => invoice.status !== CLAIM_STATUS.duplicate);
  // Already-assessed invoices do not create a new shortfall alongside a
  // separately paid invoice. Retain their identity and outcome in the notes.
  const current = invoices.some((invoice) => minorUnits(invoice.paid) > 0)
    ? paidInvoices
    : invoices;
  const claimed = sum(current, 'claimed');
  const paid = sum(invoices, 'paid');
  const status = invoices.every((invoice) => invoice.status === CLAIM_STATUS.duplicate)
    ? CLAIM_STATUS.duplicate
    : current.every((invoice) => invoice.status === CLAIM_STATUS.paid)
      ? CLAIM_STATUS.paid
      : current.every((invoice) =>
            [CLAIM_STATUS.paid, CLAIM_STATUS.planRate].includes(invoice.status),
          )
        ? CLAIM_STATUS.planRate
        : minorUnits(paid) === 0
          ? CLAIM_STATUS.rejected
          : CLAIM_STATUS.partial;
  return {
    ...first,
    claimed,
    paid,
    status,
    provider: [...new Set(invoices.map((invoice) => invoice.provider))].join('; '),
    invoice: invoices.map((invoice) => invoice.invoice).join('; '),
    treatment_date:
      invoices
        .map((invoice) => invoice.treatment_date)
        .filter(Boolean)
        .sort()[0] || '',
    payment_date: first.payment_date,
    benefit_categories: [
      ...new Set(invoices.map((invoice) => invoice.benefit_categories).filter(Boolean)),
    ].join('; '),
    is_dental: invoices.some((invoice) => invoice.is_dental === 'True') ? 'True' : 'False',
    notes: invoices
      .filter((invoice) => invoice.notes || invoice.status === CLAIM_STATUS.duplicate)
      .map(
        (invoice) =>
          `Invoice ${invoice.invoice}: ${invoice.status}${invoice.notes ? ' — ' + invoice.notes : ''}`,
      )
      .join(' | '),
    warnings: invoices.flatMap((invoice) => invoice.warnings),
    errors: [...errors, ...invoiceErrors],
  };
}

function parseClaimSegment(seg, ref, member, fullText, nClaims, previousInvoices = new Map()) {
  const warnings = [];
  /** @type {Array<{code: string, message: string}>} */
  const errors = [];
  const adjustment = /Total\s+adjustment\s+payment\s+made\b/i.test(seg);
  const assessment = adjustment ? currentAssessment(seg, errors, previousInvoices) : seg;
  // A claim can contain several separately assessed invoices. Split only at
  // explicit provider/invoice boundaries; repeated totals within one invoice
  // remain ambiguous and must never be silently added together.
  const invoiceMarks = [...assessment.matchAll(/For\s+treatment\s+at\s+/gi)];
  if (invoiceMarks.length > 1) {
    const invoices = invoiceMarks.map((mark, index) =>
      parseClaimSegment(
        assessment.slice(mark.index, invoiceMarks[index + 1]?.index),
        ref,
        member,
        fullText,
        Math.max(nClaims, 2),
        previousInvoices,
      ),
    );
    const prefix = assessment.slice(0, invoiceMarks[0].index);
    if (
      prefix.split(/\r?\n/).some((line) => DATED_ROW.test(line)) ||
      /Total\s+payment\s+made\s+to/i.test(prefix)
    )
      errors.push({
        code: 'AMBIGUOUS_INVOICES',
        message: 'assessment amounts precede the first invoice — review manually',
      });
    return combineInvoices(invoices, errors);
  }
  const currencies = statementCurrencies(
    fullText.slice(0, fullText.search(/\bFor\s+Claim\b/i)),
    assessment,
    errors,
  );
  const converted = !!currencies?.columns;
  const grossHeading = GROSS_HEADING.exec(assessment);
  const netAmountTable =
    grossHeading && /tax\s*\/\s*discount/i.test(assessment.slice(grossHeading.index));
  const provM = INVOICE_HEADING.exec(assessment.slice(invoiceMarks[0]?.index ?? assessment.length));
  const provider = provM ? provM[1].replace(/\s+/g, ' ').trim() : '';
  const invoice = provM ? provM[2].replace(/\s+/g, ' ').trim() : '';
  if (!provM) warnings.push('provider line not found');
  const previous = previousInvoices.get(invoice);
  // An adjustment can repeat a previous invoice with just its claimed column.
  // Only accept a line that matches the earlier date, benefit and claimed amount.
  const previousRows = new Set();
  for (const line of previous?.split(/\r?\n/) || []) {
    const cells = line.trim().split(/\s{2,}/);
    if (
      DATED_ROW.test(line) &&
      cells.length >= 4 &&
      AMOUNT_CELL.test(compactAmount(cells.at(-1)))
    ) {
      cells.pop();
      previousRows.add(cells.join(' '));
    }
  }
  let singleAmount = false;
  let inTable = !invoiceMarks.length;
  const benefit = [];
  for (const line of assessment.split(/\r?\n/)) {
    if (/^\s*For\s+treatment\s+at\b/i.test(line)) inTable = true;
    if (/^\s*Treatment\s+date\s+Benefit\s+or\s+deduction\b/i.test(line)) {
      singleAmount = SINGLE_AMOUNT_HEADER.test(line);
      inTable = true;
    }
    if (/^\s*Total\s+payment\s+made\s+to\b/i.test(line)) inTable = false;
    // A missing or damaged date must not silently remove a positive charge.
    // Undated deductions may have negative amounts and are not benefit rows.
    if (!DATED_ROW.test(line) && !(inTable && ORPHAN_AMOUNT.test(line))) continue;
    const cells = line.trim().split(/\s{2,}/);
    const amountCells = [];
    while (cells.length > 1 && AMOUNT_CELL.test(compactAmount(cells[cells.length - 1]))) {
      amountCells.unshift(cells.pop());
    }
    const amounts = amountCells.map(parseMoney);
    if (
      !amounts.length ||
      amounts.some((value) => !Number.isSafeInteger(value)) ||
      (!converted && amounts.length > 2) ||
      (!converted && netAmountTable && amounts.length !== 2) ||
      (converted &&
        (amounts.length !== currencies.columns ||
          amountCells.some(
            (cell, index) =>
              !matchesCurrency(
                cell,
                index === amountCells.length - 1 ? currencies.paid : currencies.claimed,
              ),
          ))) ||
      cells.length < 2 ||
      !/^\d{2}\/\d{2}\/\d{4}$/.test(cells[0]) ||
      !validDate(ddmmyyyyToIso(cells[0])) ||
      cells
        .slice(1)
        .some(
          (cell) =>
            /^(?:n\s*\/\s*a|not available|[-–—]+|[£€])$/i.test(cell) ||
            /[£€]\s*[-+]?\d|^[-+]?\d[\d,.]*[A-Za-z]*$|(?:^|\s)-?\d[\d,]*\.\d+(?:\s|$)/.test(cell),
        )
    ) {
      errors.push({
        code: 'UNPARSED_BENEFIT',
        message: 'a dated benefit row could not be parsed completely — review manually',
      });
      continue;
    }
    const date = ddmmyyyyToIso(cells.shift());
    const desc = cells.join(' ').trim();
    const nonPayable = /non ?payable item/i.test(desc);
    // A blank claimed cell collapses into the spacing before the paid cell.
    // The remaining figure alone cannot establish a full payment.
    if (
      !converted &&
      !netAmountTable &&
      (singleAmount
        ? amounts.length !== 1
        : amounts.length === 1 &&
          !nonPayable &&
          !previousRows.has(
            line
              .trim()
              .split(/\s{2,}/)
              .join(' '),
          ))
    ) {
      errors.push({
        code: 'UNPARSED_BENEFIT',
        message: 'ambiguous claimed amount in a benefit row — review manually',
      });
      continue;
    }
    const claimed = converted
      ? amounts[amounts.length - 2]
      : nonPayable || netAmountTable
        ? amounts[amounts.length - 1]
        : amounts[0];
    benefit.push({ date, desc, claimed, nonPayable, gross: amounts[0] });
  }
  if (!benefit.length)
    errors.push({
      code: 'MISSING_BENEFITS',
      message: 'no benefit lines parsed — refusing zero-value assessment',
    });

  const totalText = !adjustment && nClaims === 1 ? fullText : assessment;
  const totalMatches = totalText.match(/Total\s+payment\s+made\s+to/gi) || [];
  const total = totalMatches.length === 1 ? findTotalLine(totalText) : null;
  if (totalMatches.length > 1) {
    errors.push({
      code: 'AMBIGUOUS_PAYMENT_TOTAL',
      message: 'multiple payment totals for one claim — review manually',
    });
  } else if (!total) {
    errors.push({
      code: 'MISSING_PAYMENT_TOTAL',
      message: 'no authoritative payment total — review manually',
    });
  }

  const claimed = benefit.reduce((s, b) => addUnits(s, b.claimed), 0);
  let paid;
  let paidInClaimCurrency;
  let paidTo = '';
  if (total) {
    paid = total.paid;
    paidInClaimCurrency = converted ? total.amounts[0] : paid;
    paidTo = total.paidTo;
    if (
      converted &&
      (total.amounts.length !== 2 ||
        !total.cells.every((cell, index) =>
          matchesCurrency(cell, index === 0 ? currencies.claimed : currencies.paid),
        ))
    )
      errors.push({
        code: 'INVALID_CONVERSION_TOTAL',
        message:
          'conversion total must give both amounts in their labelled currencies — review manually',
      });
  }

  const isDup = DUP_WORDING.test(assessment.replace(/\s+/g, ' '));
  const notLiable = NOT_LIABLE.test(assessment);
  let status;
  // Duplicate wording can describe only one item in a partly paid claim.
  // The validated total remains authoritative for the claim's payment.
  if (isDup && paid === 0 && paidInClaimCurrency === 0) {
    status = CLAIM_STATUS.duplicate;
  } else if (paidInClaimCurrency === claimed) {
    status = CLAIM_STATUS.paid;
  } else if (paidInClaimCurrency === 0) {
    status = CLAIM_STATUS.rejected;
  } else if (notLiable) {
    status = CLAIM_STATUS.planRate;
  } else {
    status = CLAIM_STATUS.partial;
  }

  const categories = [
    ...new Set(benefit.filter((b) => !b.nonPayable && b.desc).map((b) => b.desc)),
  ].join('; ');
  const isDental = /dentistry|dental|orthodont|hygien/i.test(categories + ' ' + provider)
    ? 'True'
    : 'False';
  const treatmentDate =
    benefit
      .map((b) => b.date)
      .filter(Boolean)
      .sort()[0] || '';

  let notes = '';
  if (status !== CLAIM_STATUS.paid) {
    const lines = assessment
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const reasons = [];
    for (const [index, line] of lines.entries()) {
      if (REASON_LINE.test(line)) reasons.push(line);
      else if (LIMIT_REASON.test(line.replace(/\s+/g, ' '))) {
        const reason = line.replace(/\s+-[\d,]+\.\d{2}\s*$/, '').replace(/\s+/g, ' ');
        const continuation = lines[index + 1] || '';
        reasons.push(/^agreement\.$/i.test(continuation) ? `${reason} ${continuation}` : reason);
      }
    }
    notes = [...new Set(reasons)].join(' | ').slice(0, 250);
  }
  if (netAmountTable && !converted && benefit.some((item) => item.gross !== item.claimed)) {
    const gross = fmtMoney(benefit.reduce((sum, item) => addUnits(sum, item.gross), 0));
    notes = [
      notes,
      `Invoice before tax/discount ${currencies?.claimed || ''} ${gross}; final invoice ${currencies?.claimed || ''} ${fmtMoney(claimed)}`,
    ]
      .filter(Boolean)
      .join(' | ');
  }

  return {
    member,
    claim_ref: ref,
    received_date: refToDate(ref),
    treatment_date: treatmentDate,
    currency: currencies?.claimed || '',
    claimed: fmtMoney(claimed),
    paid_currency: currencies?.paid || '',
    paid: fmtMoney(paid),
    status,
    paid_to: paidTo,
    benefit_categories: categories,
    is_dental: isDental,
    provider,
    payment_date: '',
    notes,
    invoice,
    warnings,
    errors,
    stub: false,
  };
}
