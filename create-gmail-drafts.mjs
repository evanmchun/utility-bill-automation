import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';

const waterPaymentUrl = 'https://clevelandwater51.ez-pay.io/validate.aspx?BillerID=otbEj1182A';
const sewerPaymentUrl = 'https://neorsd.ez-pay.io/Validate.aspx?BillerID=VXyerVgnqX';

// Account numbers are private and never stored in code. They come from:
//   1. utility-accounts.json (optional local backup, ignored by Git; see utility-accounts.example.json)
//   2. the tracker data files below, which override the backup when present.
async function readJsonIfExists(filePath) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function loadUtilityAccounts(root) {
  const merged = {};
  const backup = await readJsonIfExists(path.join(root, 'utility-accounts.json'));
  for (const [address, accounts] of Object.entries(backup || {})) {
    merged[address] = {};
    for (const utility of ['water', 'sewer']) {
      if (accounts?.[utility]) merged[address][utility] = String(accounts[utility]).padStart(10, '0');
    }
  }
  const sources = [
    [path.join(root, 'Water Bill', 'payment-data.json'), 'water', 'accounts'],
    [path.join(root, 'Sewer Bill', 'sewer-payment-data.json'), 'sewer', 'currentBills']
  ];
  for (const [filePath, utility, field] of sources) {
    const data = await readJsonIfExists(filePath);
    for (const item of Array.isArray(data?.[field]) ? data[field] : []) {
      if (!item.address || !item.account) continue;
      merged[item.address] ||= {};
      merged[item.address][utility] = String(item.account).padStart(10, '0');
    }
  }
  return merged;
}

function parseArgs(argv) {
  const now = new Date();
  const args = {
    month: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`,
    dryRun: false,
    property: null
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--month') args.month = argv[++i];
    else if (arg.startsWith('--month=')) args.month = arg.slice('--month='.length);
    else if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--property') args.property = argv[++i];
    else if (arg.startsWith('--property=')) args.property = arg.slice('--property='.length);
  }

  if (!/^\d{4}-\d{2}$/.test(args.month)) {
    throw new Error('Use --month YYYY-MM, for example --month 2026-05');
  }

  return args;
}

// "$1,234.56" -> 1234.56 and "($565.53)" (a credit) -> -565.53, in cents to avoid rounding drift.
function parseAmount(amount) {
  const cents = Math.round(Number(amount.replace(/[($,)]/g, '')) * 100);
  return amount.startsWith('(') ? -cents : cents;
}

function formatAmount(cents) {
  const text = `$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return cents < 0 ? `(${text})` : text;
}

// Gmail and phones turn 10-digit account numbers into tappable phone-number links. An invisible
// word joiner (U+2060) after every 3 digits stops that without changing how the number looks.
function unlinkableNumber(value) {
  return escapeHtml(String(value)).replace(/(\d{3})(?=\d)/g, '$1&#8288;');
}

// Reads a bill PDF's "current charges" (this month's usage and fees, ignoring any carried balance or credit).
// Uses pdftotext, which ships with Git for Windows.
let pdftotextPath;
function pdfText(filePath, layout) {
  const candidates = [
    process.env.PDFTOTEXT_PATH,
    'pdftotext',
    path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git', 'mingw64', 'bin', 'pdftotext.exe')
  ].filter(Boolean);
  for (const candidate of pdftotextPath ? [pdftotextPath] : candidates) {
    try {
      const text = execFileSync(candidate, [...(layout ? ['-layout'] : []), filePath, '-'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      });
      pdftotextPath = candidate;
      return text;
    } catch (error) {
      if (pdftotextPath) throw error;
    }
  }
  throw new Error('pdftotext was not found. Install Git for Windows or set PDFTOTEXT_PATH in .env.');
}

// NEORSD payment plans: the bill lists "Pay Arrangement Installment" (included in the amount due) and
// "Pay Arrangement Balance" (everything left on the plan, including that installment).
function paymentPlan(filePath) {
  const text = pdfText(filePath, true);
  const balance = text.match(/Pay Arrangement Balance\s+(-?\$[\d,]+\.\d{2})/);
  if (!balance) return null;
  const installment = text.match(/Pay Arrangement Installment\s+(-?\$[\d,]+\.\d{2})/);
  return {
    balance: parseAmount(balance[1]),
    installment: installment ? parseAmount(installment[1]) : 0
  };
}

function currentChargesCents(filePath, utility) {
  const name = path.basename(filePath);
  if (utility === 'Water') {
    // Cleveland Water lists two charge totals. Different pdftotext builds (Xpdf from Git for Windows,
    // Poppler) lay the text out differently, so try both layouts.
    // 1) Labeled totals (Poppler -layout): "Cleveland Water Total 57.37" and "Local & Other Current Charges Total 9.60".
    const layout = pdfText(filePath, true);
    const waterTotal = layout.match(/Cleveland Water Total\s+(\d[\d,]*\.\d{2})/);
    const localTotal = layout.match(/Local & Other Current Charges Total\s+(\d[\d,]*\.\d{2})/);
    if (waterTotal && localTotal) return parseAmount(`$${waterTotal[1]}`) + parseAmount(`$${localTotal[1]}`);
    // 2) Xpdf raw text: "Your current Bill has 2 Charges: ..." followed by a line with the charge amounts.
    const match = pdfText(filePath, false).match(/Your current Bill has (\d+) Charges?:[^\n]*\n\s*\n?([^\n]+)/);
    const count = Number(match?.[1]);
    const values = match?.[2].trim().split(/\s+/).slice(0, count);
    if (values?.length === count && values.every((v) => /^\d[\d,]*\.\d{2}$/.test(v))) {
      return values.reduce((sum, v) => sum + parseAmount(`$${v}`), 0);
    }
  } else {
    // NEORSD: summary row = previous balance, payments, adjustments, balance forward, current charges, total due.
    for (const line of pdfText(filePath, true).split('\n')) {
      const values = line.match(/-?\$[\d,]+\.\d{2}/g);
      if (values?.length === 6) return parseAmount(values[4].replace('-', ''));
    }
  }
  throw new Error(`Could not read this month's ${utility.toLowerCase()} charges from ${name}.`);
}

// The date a bill was issued, as YYYY-MM-DD. Payments made after this date are not on the bill yet.
// Cleveland Water: "Account Summary as of Nov 24, 2026". NEORSD: "BILLING DATE: 10/26/2026" (Xpdf puts the
// date on a later line, so take the first date after the label).
const monthNumbers = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
function statementDate(filePath, utility) {
  const text = pdfText(filePath, true);
  const ymd = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (utility === 'Water') {
    const match = text.match(/Account Summary as of\s+([A-Z][a-z]{2})[a-z]*\.?\s+(\d{1,2}),\s+(\d{4})/);
    if (match && monthNumbers[match[1]]) return ymd(match[3], monthNumbers[match[1]], match[2]);
  } else {
    const match = text.match(/BILLING DATE:?[\s\S]*?(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (match) return ymd(match[3], match[1], match[2]);
  }
  throw new Error(`Could not read the bill date from ${path.basename(filePath)}.`);
}

// Payments from the portal trackers ("View Payment History.bat" refreshes them).
// Only these statuses count as money paid; rejected, cancelled and aborted attempts do not.
const paidStatuses = new Set(['approved', 'paid', 'authorized', 'pending', 'processing', 'scheduled', 'posted']);
const failedStatuses = new Set(['rejected', 'cancelled', 'canceled', 'aborted', 'failed', 'declined', 'returned']);
async function loadPayments(root) {
  const result = {};
  for (const [utility, file] of [
    ['Water', path.join(root, 'Water Bill', 'payment-data.json')],
    ['Sewer', path.join(root, 'Sewer Bill', 'sewer-payment-data.json')]
  ]) {
    const data = await readJsonIfExists(file);
    result[utility] = { updatedAt: data?.updatedAt ? new Date(data.updatedAt) : null, payments: [] };
    for (const payment of Array.isArray(data?.payments) ? data.payments : []) {
      const status = String(payment.status || '').toLowerCase();
      if (failedStatuses.has(status)) continue;
      if (!paidStatuses.has(status)) {
        console.warn(`Not counting ${utility.toLowerCase()} payment with unknown status "${payment.status}": ${payment.address} ${payment.date} $${payment.amount}`);
        continue;
      }
      result[utility].payments.push({
        address: String(payment.address || '').toUpperCase(),
        date: String(payment.date || '').slice(0, 10),
        cents: Math.round(Number(payment.amount) * 100)
      });
    }
  }
  return result;
}

function shortDate(ymd) {
  const [, m, d] = ymd.split('-').map(Number);
  return `${m}/${d}`;
}

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}. Create .env from .env.example first.`);
  return value;
}

function gmailAppPassword() {
  return requireEnv('GMAIL_APP_PASSWORD').replace(/\s+/g, '');
}

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

async function withTimeout(label, promise, timeoutMs = 60000) {
  let timeout;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs / 1000}s`)), timeoutMs);
      })
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function pdfBills(folder, utilityLabel) {
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });

  const bills = entries
    .filter((entry) =>
      entry.isFile() &&
      entry.name.toLowerCase().endsWith('.pdf') &&
      entry.name.includes(` - ${utilityLabel} - `)
    )
    .map((entry) => {
      const utilityMarker = ` - ${utilityLabel} - `;
      const utilityMarkerIndex = entry.name.indexOf(utilityMarker);
      const firstSeparatorIndex = entry.name.indexOf(' - ');
      const propertyStartIndex = firstSeparatorIndex + 3;
      const property = entry.name.slice(propertyStartIndex, utilityMarkerIndex).trim();
      const amount = entry.name.slice(utilityMarkerIndex + utilityMarker.length, -4).trim();
      const timestamp = Date.parse(entry.name.slice(0, firstSeparatorIndex));

      if (firstSeparatorIndex < 0 || !property || !/^(\$[\d,]+\.\d{2}|\(\$[\d,]+\.\d{2}\))$/.test(amount) || !Number.isFinite(timestamp)) {
        throw new Error(`Could not determine the property from ${entry.name}.`);
      }

      return {
        // The saved file name ends with the bill's amount due, which can be out of date (payments since,
        // owner credits), so the emailed copy leaves it out. The amount owed is in the email text.
        attachment: {
          filename: `${entry.name.slice(0, utilityMarkerIndex)} - ${utilityLabel} bill.pdf`,
          path: path.join(folder, entry.name)
        },
        fileName: entry.name,
        amount,
        property,
        timestamp
      };
    })
    .sort((a, b) => a.property.localeCompare(b.property) || b.timestamp - a.timestamp);

  const latestBillByProperty = new Map();
  const ignoredBills = [];

  for (const bill of bills) {
    const selectedBill = latestBillByProperty.get(bill.property);
    if (!selectedBill) {
      latestBillByProperty.set(bill.property, bill);
    } else {
      ignoredBills.push(bill);
    }
  }

  for (const bill of ignoredBills) {
    console.log(`Ignoring older ${utilityLabel} PDF for ${bill.property}: ${bill.fileName}`);
  }

  return [...latestBillByProperty.values()];
}

async function buildMessage({ from, to, subject, text, html, attachments }) {
  const transport = nodemailer.createTransport({
    buffer: true,
    newline: 'unix',
    streamTransport: true
  });

  const info = await transport.sendMail({
    attachments,
    from,
    html,
    subject,
    text,
    to
  });

  return info.message;
}

async function appendDraft(client, rawMessage) {
  await withTimeout('Appending Gmail draft', client.append('[Gmail]/Drafts', rawMessage, ['\\Draft'], new Date()));
}

async function createDraft(client, options) {
  if (options.attachments.length !== 2) {
    throw new Error(`${options.subject}: expected 2 PDFs, found ${options.attachments.length}.`);
  }

  const rawMessage = await buildMessage(options);
  await appendDraft(client, rawMessage);
  console.log(`Created draft: ${options.subject} (${options.attachments.length} attachment(s))`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const gmailAddress = requireEnv('GMAIL_ADDRESS');
  const gmailPassword = gmailAppPassword();
  const recipient = requireEnv('UTILITY_BILLS_RECIPIENT');
  const zelleUsername = requireEnv('ZELLE_USERNAME');
  const propertyList = (name) => new Set(
    (process.env[name] || '')
      .split(';')
      .map((item) => item.trim().toUpperCase())
      .filter(Boolean)
  );
  const zelleOnlyProperties = propertyList('ZELLE_ONLY_PROPERTIES');
  // Properties with no tenant (the owner pays those bills), so no draft is made for them.
  const skipProperties = propertyList('SKIP_PROPERTIES');

  const root = process.cwd();
  const accountsByProperty = await loadUtilityAccounts(root);
  const payments = await loadPayments(root);
  for (const [utility, { updatedAt }] of Object.entries(payments)) {
    const hours = updatedAt ? (Date.now() - updatedAt) / 36e5 : Infinity;
    if (hours > 24) {
      console.warn(
        `WARNING: ${utility.toLowerCase()} payments were last checked ${updatedAt ? updatedAt.toLocaleString() : 'never'}. ` +
          'Recent payments may be missing; run "View Payment History.bat" first.'
      );
    }
  }
  const waterBills = await pdfBills(path.join(root, 'Water Bill', args.month), 'Water');
  const sewerBills = await pdfBills(path.join(root, 'Sewer Bill', args.month), 'Sewer');

  if (waterBills.length === 0 || sewerBills.length === 0) {
    throw new Error(
      `${args.month}: found ${waterBills.length} water and ${sewerBills.length} sewer PDFs; at least one of each is required.`
    );
  }

  const waterByProperty = new Map(waterBills.map((bill) => [bill.property, bill]));
  const sewerByProperty = new Map(sewerBills.map((bill) => [bill.property, bill]));
  const allProperties = [...new Set([...waterByProperty.keys(), ...sewerByProperty.keys()])]
    .filter((property) => !args.property || property.toLowerCase() === args.property.toLowerCase())
    .filter((property) => {
      if (!skipProperties.has(property.toUpperCase())) return true;
      console.log(`Skipping ${property} (listed in SKIP_PROPERTIES; no tenant to bill).`);
      return false;
    })
    .sort();
  if (args.property && allProperties.length === 0) {
    throw new Error(`No downloaded bills were found for ${args.property} in ${args.month}.`);
  }
  const unmatchedProperties = allProperties.filter(
    (property) => !waterByProperty.has(property) || !sewerByProperty.has(property)
  );

  if (unmatchedProperties.length) {
    throw new Error(`Missing a water or sewer PDF for: ${unmatchedProperties.join(', ')}.`);
  }

  const jobs = allProperties.map((property) => {
    const accounts = accountsByProperty[property];
    const waterBill = waterByProperty.get(property);
    const sewerBill = sewerByProperty.get(property);
    if (!accounts?.water || !accounts?.sewer) {
      throw new Error(
        `Missing water or sewer account number for ${property}. Run the payment tracker updaters, ` +
          'or add it to utility-accounts.json (see utility-accounts.example.json).'
      );
    }
    // When an account carries a credit, the tenant still owes this month's usage, so bill that instead.
    // A payment plan only spreads out the old balance, so bill the full amount owed instead of one installment.
    const owed = (bill, utility) => {
      const cents = parseAmount(bill.amount);
      // Amount due = carried balance + this month's charges. If it is less than the charges, the account
      // started from a credit (the owner's overpayment), so the tenant owes the full charges, even once the
      // credit runs out and a small amount is due again.
      let charges = null;
      try {
        charges = currentChargesCents(bill.attachment.path, utility);
      } catch (error) {
        if (cents < 0) throw error;
        console.warn(`${property}: ${error.message} Using the amount due without a credit check.`);
      }
      if (charges !== null && cents < charges) {
        return { amount: formatAmount(charges), cents: charges, note: " (this month's charges)" };
      }
      const plan = utility === 'Sewer' ? paymentPlan(bill.attachment.path) : null;
      const billed = plan ? cents - plan.installment + plan.balance : cents;
      const notes = plan ? [`includes ${formatAmount(plan.balance)} payment plan balance`] : [];
      // Subtract payments made after the bill was issued, so a tenant who already paid isn't billed again.
      const billDate = statementDate(bill.attachment.path, utility);
      const paidAfter = payments[utility].payments.filter(
        (payment) => payment.address === property.toUpperCase() && payment.date > billDate
      );
      const paid = paidAfter.reduce((sum, payment) => sum + payment.cents, 0);
      if (paid > 0) {
        const dates = [...new Set(paidAfter.map((payment) => shortDate(payment.date)))].join(', ');
        notes.push(billed - paid <= 0 ? `paid in full ${dates}` : `${formatAmount(paid)} already paid ${dates}`);
      }
      const remaining = Math.max(0, billed - paid);
      return {
        amount: formatAmount(remaining),
        cents: remaining,
        note: notes.length ? ` (${notes.join('; ')})` : ''
      };
    };
    const water = owed(waterBill, 'Water');
    const sewer = owed(sewerBill, 'Sewer');
    const usageNote = (item) => item.note;
    const total = formatAmount(water.cents + sewer.cents);
    // Zelle-only properties are paid to the business by Zelle, so the portal payment links are left out.
    const zelleOnly = zelleOnlyProperties.has(property.toUpperCase());
    const isCredit = total.startsWith('(') || total === '$0.00';
    const paidUp = total === '$0.00' && [water, sewer].some((item) => item.note.includes('paid in full'));
    const intro = [
      `Attached are the current water and sewer bills for ${property}.`,
      paidUp
        ? 'Both bills have already been paid, so nothing is owed right now.'
        : zelleOnly
          ? isCredit ? '' : 'Please pay the total by Zelle using the info below.'
          : 'Below are the links to the payment pages.'
    ].filter(Boolean).join(' ');

    return {
      attachments: [waterBill.attachment, sewerBill.attachment],
      html: [
        '<p>Hi Crystal,</p>',
        `<p>${escapeHtml(intro)}</p>`,
        `<p>Water: <strong>${escapeHtml(water.amount)}</strong>${escapeHtml(usageNote(water))}<br>`,
        `Account #: ${unlinkableNumber(accounts.water)}`,
        zelleOnly ? '</p>' : `<br><a href="${waterPaymentUrl}">${waterPaymentUrl}</a></p>`,
        `<p>Sewer: <strong>${escapeHtml(sewer.amount)}</strong>${escapeHtml(usageNote(sewer))}<br>`,
        `Account #: ${unlinkableNumber(accounts.sewer)}`,
        zelleOnly ? '</p>' : `<br><a href="${sewerPaymentUrl}">${sewerPaymentUrl}</a></p>`,
        `<p>Total: <strong>${escapeHtml(total)}</strong></p>`,
        `<p>Zelle: <strong>${escapeHtml(zelleUsername)}</strong></p>`,
        '<p>Thanks,<br><br>Jay</p>'
      ].join(''),
      text: [
        'Hi Crystal,',
        '',
        intro,
        '',
        `Water: ${water.amount}${usageNote(water)}`,
        `Account #: ${accounts.water}`,
        ...(zelleOnly ? [] : [waterPaymentUrl]),
        '',
        `Sewer: ${sewer.amount}${usageNote(sewer)}`,
        `Account #: ${accounts.sewer}`,
        ...(zelleOnly ? [] : [sewerPaymentUrl]),
        '',
        `Total: ${total}`,
        '',
        `Zelle: ${zelleUsername}`,
        '',
        'Thanks,',
        '',
        'Jay'
      ].join('\n'),
      property,
      summary: `water ${water.amount}${usageNote(water)} + sewer ${sewer.amount}${usageNote(sewer)} = total ${total}${zelleOnly ? ' [Zelle only, no portal links]' : ''}`,
      subject: `Water/Sewer - ${property} - ${args.month}`
    };
  });

  if (args.dryRun) {
    for (const job of jobs) {
      console.log(`Ready: ${job.subject} (${job.attachments.length} attachments): ${job.summary}`);
    }
    console.log(`Dry run complete: ${jobs.length} Gmail drafts are ready; nothing was created or sent.`);
    return;
  }

  const client = new ImapFlow({
    auth: {
      pass: gmailPassword,
      user: gmailAddress
    },
    authTimeout: 30000,
    connectionTimeout: 30000,
    host: 'imap.gmail.com',
    logger: false,
    port: 993,
    secure: true
  });

  console.log(`Connecting to Gmail as ${gmailAddress}...`);
  await withTimeout('Connecting to Gmail', client.connect());
  console.log('Connected. Creating drafts...');
  try {
    for (const job of jobs) {
      console.log(`${job.subject}: found ${job.attachments.length} attachment(s).`);
      await createDraft(client, {
        attachments: job.attachments,
        from: gmailAddress,
        html: job.html,
        subject: job.subject,
        text: job.text,
        to: recipient
      });
    }
  } finally {
    await withTimeout('Logging out of Gmail', client.logout(), 15000).catch(() => {});
  }
}

main().catch((error) => {
  console.error(error.responseText || error.response || error.message);
  process.exit(1);
});
