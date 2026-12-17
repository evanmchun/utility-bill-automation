import 'dotenv/config';
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';

const BILLER_ID = 'VXyerVgnqX';
const LOGIN_URL = `https://secure8.i-doxs.net/BDX/default.aspx?BillerID=${BILLER_ID}`;
const HOME_URL = 'https://secure8.i-doxs.net/BDX/Secure/Home.aspx';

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
    manualSecurity: false,
    outputDir: process.env.OUTPUT_DIR || '.',
    headless: (process.env.HEADLESS || 'true').toLowerCase() !== 'false'
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--all') args.all = true;
    else if (arg === '--debug') args.debug = true;
    else if (arg === '--manual-security') args.manualSecurity = true;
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
    const username = process.env[`NEORSD_USERNAME${suffix}`];
    const password = process.env[`NEORSD_PASSWORD${suffix}`];
    if (!username && !password) continue;
    if (!username || !password) {
      throw new Error(`NEORSD_USERNAME${suffix} and NEORSD_PASSWORD${suffix} must both be set.`);
    }
    credentials.push({ username, password, suffix, index });
  }
  if (credentials.length === 0) requireEnv('NEORSD_USERNAME');
  return credentials;
}

function securityAnswerFor(questionText, suffix = '') {
  const normalized = questionText.toLowerCase();
  if (normalized.includes('favorite movie')) return process.env[`NEORSD_SECURITY_MOVIE${suffix}`] || requireEnv('NEORSD_SECURITY_MOVIE');
  if (normalized.includes('favorite food')) return process.env[`NEORSD_SECURITY_FOOD${suffix}`] || requireEnv('NEORSD_SECURITY_FOOD');
  const fallback = process.env[`NEORSD_SECURITY_ANSWER${suffix}`] || process.env.NEORSD_SECURITY_ANSWER;
  if (fallback) return fallback;
  throw new Error(`No configured answer for security question: ${questionText}`);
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
  const match = text.match(/([A-Z][a-z]{2}\s+\d{1,2},\s+\d{4})\s*Bill\s*(\d+)\s*(\$[\d,.]+|\(\$[\d,.]+\))/);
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

async function loginToNeorsd(page, credential, args) {
  await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Username:').fill(credential.username);
  await page.getByLabel('Password:').fill(credential.password);
  await Promise.all([
    page.waitForURL('**/Secure/**', { timeout: 45000 }),
    page.getByRole('button', { name: 'Sign In' }).click()
  ]);
  await page.waitForLoadState('domcontentloaded');

  if (page.url().includes('/Secure/SecretQuestion.aspx')) {
    if (args.manualSecurity) {
      console.log('Security question is open in the browser. Answer it manually and submit it once to trust this browser profile.');
      await page.waitForURL('**/Secure/Home.aspx', { timeout: 10 * 60 * 1000 });
      await page.waitForLoadState('domcontentloaded');
      return;
    }

    const bodyText = await page.locator('body').innerText();
    const questionMatch = bodyText.match(/Secret Question:\s*([^\n\r]+)/);
    const question = questionMatch?.[1]?.trim() || bodyText;
    const answer = securityAnswerFor(question, credential.suffix);
    await page.getByLabel('Answer:').fill(answer);
    await page.getByLabel('Do not ask me security questions at this browser').check();
    await Promise.all([
      page.waitForURL('**/Secure/Home.aspx', { timeout: 45000 }),
      page.getByRole('button', { name: 'Submit' }).click()
    ]);
    await page.waitForLoadState('domcontentloaded');
  }

  if (!page.url().includes('/Secure/Home.aspx')) {
    throw new Error(`Login did not reach dashboard. The saved security answer may not match Kubra's record. Current URL: ${page.url()}\n${(await page.locator('body').innerText()).slice(0, 1200)}`);
  }

  await page.waitForURL('**/Secure/Home.aspx', { timeout: 45000 });
}

async function currentBillLinks(page) {
  return page.locator('a').evaluateAll((links) => links
    .map((link) => ({
      id: link.id,
      text: (link.textContent || '').replace(/\s+/g, ' ').trim()
    }))
    .filter((link) => link.id && /Bill\s*\d+\s*\(?\$/.test(link.text)));
}

async function accountAddressMap(page) {
  const bodyText = await page.locator('body').innerText();
  const lines = bodyText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const addresses = new Map();

  for (let i = 0; i < lines.length - 1; i += 1) {
    const match = lines[i].match(/^Account Number:\s*(\d+)$/);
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
  const filename = safePart(`${bill.dateText} - ${addressPart} - Sewer - ${bill.amount}.pdf`);
  const filePath = path.join(folder, filename);
  await fs.writeFile(filePath, await response.body());

  await page.goto(HOME_URL, { waitUntil: 'domcontentloaded' });
  return filePath;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const credentials = credentialSets();
  const downloaded = new Set();
  let foundCount = 0;

  for (const credential of credentials) {
    const profileDir = path.resolve(credential.index === 1 ? '.browser-profile' : `.browser-profile-${credential.index}`);
    const context = await chromium.launchPersistentContext(profileDir, { acceptDownloads: true, headless: args.headless });
    const page = context.pages()[0] || await context.newPage();
    try {
      await loginToNeorsd(page, credential, args);
      const addresses = await accountAddressMap(page);
      const rawLinks = await currentBillLinks(page);
      const parsedBills = rawLinks
        .map((link) => parseBillLink(link.text, link.id))
        .filter(Boolean)
        .map((bill) => ({ ...bill, address: addresses.get(bill.account) }));
      const bills = selectBillsForRun(parsedBills, addresses, args);
      foundCount += bills.length;

      if (bills.length === 0 && args.debug) {
        console.log(`Debug bill-ish links for login ${credential.index}:`);
        for (const link of rawLinks) console.log(JSON.stringify(link));
        console.log('Page URL:', page.url());
        console.log((await page.locator('body').innerText()).slice(0, 4000));
      }

      console.log(`Login ${credential.index}: found ${bills.length} bill(s).`);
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
  if (foundCount === 0) console.log(args.all ? 'No bill links found.' : `No bill links found for ${args.month}.`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
