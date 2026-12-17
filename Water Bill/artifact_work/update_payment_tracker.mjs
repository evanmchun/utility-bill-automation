import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from '../node_modules/playwright/index.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..');
const automationRoot = path.resolve(projectRoot, '..');
const dataPath = path.join(projectRoot, 'payment-data.json');
const builderPath = path.join(scriptDir, 'build_payment_workbook.mjs');
const builtWorkbook = path.join(projectRoot, 'outputs', 'payment_organization_20260814', 'water-payment-tracker-2026-08-14.xlsx');
const targetWorkbook = path.join(automationRoot, 'Check_payments', 'water-payment-tracker-2026-08-14.xlsx');

const MONTHS = {
  Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06',
  Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12'
};

async function loadEnv() {
  const text = await fs.readFile(path.join(projectRoot, '.env'), 'utf8');
  const values = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator < 1) continue;
    const name = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[name] = value;
  }
  return values;
}

function required(values, name) {
  const value = values[name];
  if (!value) throw new Error(`Missing ${name} in ${path.join(projectRoot, '.env')}`);
  return value;
}

function credentialSets(env) {
  const credentials = [];
  for (let index = 1; index <= 20; index += 1) {
    const suffix = index === 1 ? '' : `_${index}`;
    const username = env[`CLEVELANDWATER_USERNAME${suffix}`];
    const password = env[`CLEVELANDWATER_PASSWORD${suffix}`];
    if (!username && !password) continue;
    if (!username || !password) {
      throw new Error(`CLEVELANDWATER_USERNAME${suffix} and CLEVELANDWATER_PASSWORD${suffix} must both be set.`);
    }
    credentials.push({ username, password });
  }
  if (credentials.length === 0) required(env, 'CLEVELANDWATER_USERNAME');
  return credentials;
}

function monthDateToIso(text) {
  const match = text.match(/^([A-Z][a-z]{2})\s+(\d{1,2}),\s+(\d{4})$/);
  if (!match || !MONTHS[match[1]]) throw new Error(`Could not parse payment date: ${text}`);
  return `${match[3]}-${MONTHS[match[1]]}-${String(match[2]).padStart(2, '0')}`;
}

function numericDateToIso(text) {
  const match = text.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) throw new Error(`Could not parse payment date: ${text}`);
  return `${match[3]}-${match[1]}-${match[2]}`;
}

function money(text) {
  return Number(String(text).replace(/[$,]/g, ''));
}

function paymentKey(payment) {
  return `${payment.account}|${payment.date}|${Number(payment.amount).toFixed(2)}`;
}

async function login(page, username, password) {
  await page.goto('https://my.clevelandwater.com/', { waitUntil: 'domcontentloaded' });
  await page.locator('#edit-name').fill(username);
  await page.locator('#edit-pass').fill(password);
  await Promise.all([
    page.waitForURL('**/dashboard', { timeout: 30000 }),
    page.getByRole('link', { name: 'Log In' }).click()
  ]);
  await page.waitForFunction(() => typeof window.kubraLogin === 'function');
  await page.evaluate(() => window.kubraLogin());
  await page.waitForURL('https://secure8.i-doxs.net/BDX/Secure/Home.aspx', { timeout: 45000 });
  await page.waitForLoadState('domcontentloaded');
}

async function addressMap(page) {
  const lines = (await page.locator('body').innerText())
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const addresses = new Map();
  for (let index = 0; index < lines.length - 1; index += 1) {
    const match = lines[index].match(/^Account Number:\s*(\d{10})$/);
    if (match && lines[index + 1] && !lines[index + 1].includes(':')) {
      addresses.set(match[1], lines[index + 1]);
    }
  }
  return addresses;
}

async function dashboardPayments(page, addresses) {
  const activities = await page.locator('a').evaluateAll((links) => links.map((link) =>
    (link.textContent || '').replace(/\s+/g, ' ').trim()
  ).filter((text) => /Payment\d{10}\$/.test(text)));

  return activities.map((text) => {
    const match = text.match(/^([A-Z][a-z]{2}\s+\d{1,2},\s+\d{4})Payment(\d{10})\$([\d,.]+)(.+)$/);
    if (!match) return null;
    const account = match[2];
    return {
      address: addresses.get(account) || account,
      account,
      date: monthDateToIso(match[1]),
      amount: money(match[3]),
      status: match[4].trim(),
      source: 'Not shown',
      billTotal: null,
      recordOrigin: 'Dashboard activity only',
      dateSource: 'Dashboard activity date'
    };
  }).filter(Boolean);
}

// The dashboard lists each account with "Current Balance:$97.17" (or "($528.62)" for a credit). Unlike the
// bill amount, this goes down when a payment posts.
async function dashboardBalances(page) {
  const lines = (await page.locator('body').innerText())
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const balances = new Map();
  let account = null;
  for (const line of lines) {
    const accountMatch = line.match(/^Account Number:\s*(\d{10})$/);
    if (accountMatch) account = accountMatch[1];
    const balanceMatch = line.match(/^Current Balance:\s*(\()?\$([\d,]+\.\d{2})\)?$/);
    if (balanceMatch && account && !balances.has(account)) {
      balances.set(account, (balanceMatch[1] ? -1 : 1) * money(balanceMatch[2]));
    }
  }
  return balances;
}

async function dashboardCurrentBills(page, addresses) {
  const balances = await dashboardBalances(page);
  const links = await page.locator('a').evaluateAll((items) => items.map((link) =>
    (link.textContent || '').replace(/\s+/g, ' ').trim()
  ).filter((text) => /Bill\d{10}\(?\$/.test(text)));
  const latestByAccount = new Map();
  for (const text of links) {
    const match = text.match(/^([A-Z][a-z]{2}\s+\d{1,2},\s+\d{4})Bill(\d{10})(\()?\$([\d,.]+)/);
    if (!match) continue;
    const account = match[2];
    const dueDate = monthDateToIso(match[1]);
    const existing = latestByAccount.get(account);
    if (!existing || dueDate > existing.dueDate) {
      latestByAccount.set(account, {
        address: addresses.get(account) || account,
        account,
        // A credit is shown as ($528.62); store it as a negative amount.
        billAmount: (match[3] ? -1 : 1) * money(match[4]),
        currentBalance: balances.has(account) ? balances.get(account) : (match[3] ? -1 : 1) * money(match[4]),
        dueDate
      });
    }
  }
  return [...latestByAccount.values()];
}

async function paymentHistory(page, addresses) {
  await page.goto('https://secure8.i-doxs.net/BDX/Secure/PayHistory.aspx', { waitUntil: 'domcontentloaded' });
  const pageNumbers = await page.locator('#ddlTes option').evaluateAll((options) => options.map((option) => option.value));
  const payments = [];

  for (let index = 0; index < pageNumbers.length; index += 1) {
    const pageNumber = pageNumbers[index];
    if (index > 0) {
      await page.getByRole('link', { name: pageNumber, exact: true }).click();
      await page.waitForFunction((expected) => document.querySelector('#ddlTes')?.value === expected, pageNumber, { timeout: 30000 });
    }
    const rowTexts = await page.locator('div.GridRow415, div.GridAlternatingRow415').allInnerTexts();
    for (const rowText of rowTexts) {
      const parts = rowText.split(/\t|\r?\n/).map((part) => part.trim()).filter(Boolean);
      if (parts.length < 6 || !/^\d{10}$/.test(parts[0])) continue;
      const account = parts[0];
      payments.push({
        address: addresses.get(account) || account,
        account,
        date: numericDateToIso(parts[3]),
        amount: money(parts[2]),
        status: parts[4],
        source: parts[5],
        billTotal: money(parts[1]),
        recordOrigin: 'Payment History',
        dateSource: 'Portal payment date'
      });
    }
  }
  return payments;
}

async function main() {
  const env = await loadEnv();
  const credentials = credentialSets(env);
  const browser = await chromium.launch({ headless: true });
  const allPortalPayments = [];
  const allActivityPayments = [];
  const currentBillsByAccount = new Map();
  const accountsByNumber = new Map();
  try {
    for (const credential of credentials) {
      const context = await browser.newContext();
      const page = await context.newPage();
      try {
        await login(page, credential.username, credential.password);
        const addresses = await addressMap(page);
        for (const [account, address] of addresses) accountsByNumber.set(account, { account, address });
        allActivityPayments.push(...await dashboardPayments(page, addresses));
        for (const bill of await dashboardCurrentBills(page, addresses)) currentBillsByAccount.set(bill.account, bill);
        allPortalPayments.push(...await paymentHistory(page, addresses));
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }

  const merged = new Map(allPortalPayments.map((payment) => [paymentKey(payment), payment]));
  for (const payment of allActivityPayments) {
    if (!merged.has(paymentKey(payment))) merged.set(paymentKey(payment), payment);
  }
  const payments = [...merged.values()].sort((a, b) => b.date.localeCompare(a.date) || a.account.localeCompare(b.account));
  const payload = {
    updatedAt: new Date().toISOString(),
    accounts: [...accountsByNumber.values()].sort((a, b) => a.address.localeCompare(b.address)),
    currentBills: [...currentBillsByAccount.values()].sort((a, b) => a.address.localeCompare(b.address)),
    payments
  };
  await fs.writeFile(dataPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

  execFileSync(process.execPath, [builderPath], { cwd: scriptDir, stdio: 'inherit' });
  await fs.mkdir(path.dirname(targetWorkbook), { recursive: true });
  await fs.copyFile(builtWorkbook, targetWorkbook);

  console.log(`Updated ${payments.length} payment records.`);
  console.log(`Workbook: ${targetWorkbook}`);
}

main().catch((error) => {
  console.error(`Update failed: ${error.message}`);
  if (process.env.DEBUG) console.error(error.stack);
  process.exitCode = 1;
});
