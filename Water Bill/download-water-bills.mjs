import 'dotenv/config';
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';

const MONTHS = {
  Jan: '01',
  Feb: '02',
  Mar: '03',
  Apr: '04',
  May: '05',
  Jun: '06',
  Jul: '07',
  Aug: '08',
  Sep: '09',
  Oct: '10',
  Nov: '11',
  Dec: '12'
};

function parseArgs(argv) {
  const args = {
    // Local time, matching create-gmail-drafts.mjs (UTC rolls to next month hours early on the last day).
    month: `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`,
    all: false,
    debug: false,
    outputDir: process.env.OUTPUT_DIR || '.',
    headless: (process.env.HEADLESS || 'true').toLowerCase() !== 'false'
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--all') args.all = true;
    else if (arg === '--debug') args.debug = true;
    else if (arg === '--visible') args.headless = false;
    else if (arg === '--month') args.month = argv[++i];
    else if (arg.startsWith('--month=')) args.month = arg.slice('--month='.length);
    else if (arg === '--output') args.outputDir = argv[++i];
    else if (arg.startsWith('--output=')) args.outputDir = arg.slice('--output='.length);
  }

  if (!args.all && !/^\d{4}-\d{2}$/.test(args.month)) {
    throw new Error('Use --month YYYY-MM, for example --month 2026-05');
  }

  return args;
}

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}. Create .env from .env.example first.`);
  return value;
}

function credentialSets() {
  const credentials = [];
  for (let index = 1; index <= 20; index += 1) {
    const suffix = index === 1 ? '' : `_${index}`;
    const username = process.env[`CLEVELANDWATER_USERNAME${suffix}`];
    const password = process.env[`CLEVELANDWATER_PASSWORD${suffix}`];
    if (!username && !password) continue;
    if (!username || !password) {
      throw new Error(`CLEVELANDWATER_USERNAME${suffix} and CLEVELANDWATER_PASSWORD${suffix} must both be set.`);
    }
    credentials.push({ username, password, label: `login ${index}` });
  }
  if (credentials.length === 0) {
    requireEnv('CLEVELANDWATER_USERNAME');
  }
  return credentials;
}

function billMonth(dateText) {
  const match = dateText.match(/^([A-Z][a-z]{2})\s+(\d{1,2}),\s+(\d{4})$/);
  if (!match || !MONTHS[match[1]]) {
    throw new Error(`Could not parse bill date: ${dateText}`);
  }
  return `${match[3]}-${MONTHS[match[1]]}`;
}

function billTimestamp(dateText) {
  const match = dateText.match(/^([A-Z][a-z]{2})\s+(\d{1,2}),\s+(\d{4})$/);
  if (!match || !MONTHS[match[1]]) {
    throw new Error(`Could not parse bill date: ${dateText}`);
  }
  return Date.UTC(Number(match[3]), Number(MONTHS[match[1]]) - 1, Number(match[2]));
}

function safePart(value) {
  return value
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseBillLink(text, id) {
  const match = text.match(/([A-Z][a-z]{2}\s+\d{1,2},\s+\d{4})\s*Bill\s*(\d{10})\s*(\$[\d,.]+|\(\$[\d,.]+\))/);
  if (!match) return null;
  return {
    id,
    text,
    dateText: match[1],
    month: billMonth(match[1]),
    timestamp: billTimestamp(match[1]),
    account: match[2],
    amount: match[3]
  };
}

async function loginToClevelandWater(page, username, password) {
  await page.goto('https://my.clevelandwater.com/', { waitUntil: 'domcontentloaded' });
  await page.locator('#edit-name').fill(username);
  await page.locator('#edit-pass').fill(password);
  await Promise.all([
    page.waitForURL('**/dashboard', { timeout: 30000 }),
    page.getByRole('link', { name: 'Log In' }).click()
  ]);
}

async function openKubra(page) {
  await page.waitForFunction(() => typeof window.kubraLogin === 'function');
  await page.evaluate(() => window.kubraLogin());
  await page.waitForURL('https://secure8.i-doxs.net/BDX/Secure/Home.aspx', { timeout: 45000 });
  await page.waitForLoadState('domcontentloaded');
}

async function currentBillLinks(page) {
  return page.locator('a').evaluateAll((links) => links
    .map((link) => ({
      id: link.id,
      text: (link.textContent || '').replace(/\s+/g, ' ').trim()
    }))
    .filter((link) => link.id && /Bill\s*\d{10}\s*\(?\$/.test(link.text)));
}

async function accountAddressMap(page) {
  const bodyText = await page.locator('body').innerText();
  const lines = bodyText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const addresses = new Map();

  for (let i = 0; i < lines.length - 1; i += 1) {
    const match = lines[i].match(/^Account Number:\s*(\d{10})$/);
    if (match) {
      const nextLine = lines[i + 1];
      if (nextLine && !nextLine.includes(':')) {
        addresses.set(match[1], nextLine);
      }
    }
  }

  return addresses;
}

function selectBillsForRun(bills, addresses, args) {
  if (args.all) {
    return bills;
  }

  const selected = [];
  const accountNumbers = [...addresses.keys()];

  for (const account of accountNumbers) {
    const accountBills = bills
      .filter((bill) => bill.account === account)
      .sort((a, b) => b.timestamp - a.timestamp);
    const targetBill = accountBills.find((bill) => bill.month === args.month);
    const previousBill = accountBills.find((bill) => bill.month < args.month);
    const fallbackBill = previousBill || accountBills[0];

    if (targetBill) {
      selected.push(targetBill);
    } else if (fallbackBill) {
      selected.push({ ...fallbackBill, fallbackForMonth: args.month });
    }
  }

  return selected;
}

async function downloadBill(page, bill, outputRoot, folderMonth = bill.month) {
  await page.locator(`a[id="${bill.id}"]`).click();
  await page.waitForURL('**/ViewBill.aspx', { timeout: 45000 });
  await page.waitForLoadState('domcontentloaded');

  const downloadControl = page.locator('img[alt="Download PDF"]');
  const onclick = await downloadControl.getAttribute('onclick');
  const match = onclick?.match(/document\.location\.href='([^']+)'/);
  if (!match) throw new Error(`Could not find PDF URL for account ${bill.account}`);

  const pdfUrl = new URL(match[1], page.url()).href;
  const response = await page.context().request.get(pdfUrl);
  if (!response.ok()) {
    throw new Error(`PDF request failed for account ${bill.account}: HTTP ${response.status()}`);
  }

  const folder = path.resolve(outputRoot, folderMonth);
  await fs.mkdir(folder, { recursive: true });

  const addressPart = safePart(bill.address || bill.account);
  const filename = safePart(`${bill.dateText} - ${addressPart} - Water - ${bill.amount}.pdf`);
  const filePath = path.join(folder, filename);
  await fs.writeFile(filePath, await response.body());

  await page.goto('https://secure8.i-doxs.net/BDX/Secure/Home.aspx', { waitUntil: 'domcontentloaded' });
  return filePath;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const credentials = credentialSets();

  const browser = await chromium.launch({ headless: args.headless });
  const downloaded = new Set();
  let foundCount = 0;

  try {
    for (const credential of credentials) {
      const context = await browser.newContext({ acceptDownloads: true });
      const page = await context.newPage();
      try {
        await loginToClevelandWater(page, credential.username, credential.password);
        await openKubra(page);

        const addresses = await accountAddressMap(page);
        const rawLinks = await currentBillLinks(page);
        const parsedBills = rawLinks
          .map((link) => parseBillLink(link.text, link.id))
          .filter(Boolean)
          .map((bill) => ({ ...bill, address: addresses.get(bill.account) }));
        const bills = selectBillsForRun(parsedBills, addresses, args);
        foundCount += bills.length;

        if (bills.length === 0 && args.debug) {
          console.log(`Debug bill-ish links for ${credential.label}:`);
          for (const link of rawLinks) console.log(JSON.stringify(link));
          console.log('Page URL:', page.url());
          console.log((await page.locator('body').innerText()).slice(0, 4000));
        }

        console.log(`${credential.label}: found ${bills.length} bill(s).`);
        for (const bill of bills) {
          const key = `${bill.account}|${bill.dateText}`;
          if (downloaded.has(key)) continue;
          const filePath = await downloadBill(page, bill, args.outputDir, args.all ? bill.month : args.month);
          downloaded.add(key);
          const fallbackText = bill.fallbackForMonth ? ` (fallback for ${bill.fallbackForMonth})` : '';
          console.log(`Downloaded ${bill.account} ${bill.dateText}${fallbackText}: ${filePath}`);
        }
      } finally {
        await context.close();
      }
    }
    if (foundCount === 0) {
      console.log(args.all ? 'No bill links found.' : `No bill links found for ${args.month}.`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
