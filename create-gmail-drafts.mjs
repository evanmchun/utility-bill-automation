import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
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
        attachment: {
          filename: entry.name,
          path: path.join(folder, entry.name)
        },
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
    console.log(`Ignoring older ${utilityLabel} PDF for ${bill.property}: ${bill.attachment.filename}`);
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

  const root = process.cwd();
  const accountsByProperty = await loadUtilityAccounts(root);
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

    return {
      attachments: [waterBill.attachment, sewerBill.attachment],
      html: [
        '<p>Hi Crystal,</p>',
        `<p>Attached are the current water and sewer bills for ${escapeHtml(property)}. Below are the links to the payment pages.</p>`,
        `<p>Water: <strong>${escapeHtml(waterBill.amount)}</strong><br>`,
        `Account #: ${escapeHtml(accounts.water)}<br>`,
        `<a href="${waterPaymentUrl}">${waterPaymentUrl}</a></p>`,
        `<p>Sewer: <strong>${escapeHtml(sewerBill.amount)}</strong><br>`,
        `Account #: ${escapeHtml(accounts.sewer)}<br>`,
        `<a href="${sewerPaymentUrl}">${sewerPaymentUrl}</a></p>`,
        '<p>Thanks,<br><br>Jay</p>'
      ].join(''),
      text: [
        'Hi Crystal,',
        '',
        `Attached are the current water and sewer bills for ${property}. Below are the links to the payment pages.`,
        '',
        `Water: ${waterBill.amount}`,
        `Account #: ${accounts.water}`,
        waterPaymentUrl,
        '',
        `Sewer: ${sewerBill.amount}`,
        `Account #: ${accounts.sewer}`,
        sewerPaymentUrl,
        '',
        'Thanks,',
        '',
        'Jay'
      ].join('\n'),
      property,
      subject: `Water/Sewer - ${property} - ${args.month}`
    };
  });

  if (args.dryRun) {
    for (const job of jobs) console.log(`Ready: ${job.subject} (${job.attachments.length} attachments)`);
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
