import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from '../node_modules/playwright/index.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const sewerRoot = path.resolve(scriptDir, '..');
const automationRoot = path.resolve(sewerRoot, '..');
const dataPath = path.join(sewerRoot, 'sewer-payment-data.json');
const builderPath = path.join(scriptDir, 'build_sewer_payment_workbook.mjs');
const builtWorkbook = path.join(sewerRoot, 'outputs', 'sewer_payment_tracker', 'sewer-payment-tracker.xlsx');
const targetWorkbook = path.join(automationRoot, 'Check_payments', 'sewer-payment-tracker.xlsx');
const loginUrl = 'https://secure8.i-doxs.net/BDX/default.aspx?BillerID=VXyerVgnqX';

const MONTHS = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };

async function loadEnv() {
  const text = await fs.readFile(path.join(sewerRoot, '.env'), 'utf8');
  const values = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator < 1) continue;
    values[line.slice(0, separator).trim()] = line.slice(separator + 1).trim().replace(/^['"]|['"]$/g, '');
  }
  return values;
}

function required(env, name) {
  if (!env[name]) throw new Error(`Missing ${name} in ${path.join(sewerRoot, '.env')}`);
  return env[name];
}

function credentialSets(env) {
  const credentials = [];
  for (let index = 1; index <= 20; index += 1) {
    const suffix = index === 1 ? '' : `_${index}`;
    const username = env[`NEORSD_USERNAME${suffix}`];
    const password = env[`NEORSD_PASSWORD${suffix}`];
    if (!username && !password) continue;
    if (!username || !password) {
      throw new Error(`NEORSD_USERNAME${suffix} and NEORSD_PASSWORD${suffix} must both be set.`);
    }
    credentials.push({ username, password, suffix, index });
  }
  if (credentials.length === 0) required(env, 'NEORSD_USERNAME');
  return credentials;
}

function securityAnswer(env, question, suffix = '') {
  const text = question.toLowerCase();
  if (text.includes('favorite movie')) return env[`NEORSD_SECURITY_MOVIE${suffix}`] || required(env, 'NEORSD_SECURITY_MOVIE');
  if (text.includes('favorite food')) return env[`NEORSD_SECURITY_FOOD${suffix}`] || required(env, 'NEORSD_SECURITY_FOOD');
  return env[`NEORSD_SECURITY_ANSWER${suffix}`] || required(env, 'NEORSD_SECURITY_ANSWER');
}

function monthDateToIso(text) {
  const match = text.match(/^([A-Z][a-z]{2})\s+(\d{1,2}),\s+(\d{4})$/);
  if (!match || !MONTHS[match[1]]) throw new Error(`Could not parse date: ${text}`);
  return `${match[3]}-${MONTHS[match[1]]}-${String(match[2]).padStart(2, '0')}`;
}

function numericDateToIso(text) {
  const match = text.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) throw new Error(`Could not parse date: ${text}`);
  return `${match[3]}-${match[1]}-${match[2]}`;
}

function money(text) {
  return Number(String(text).replace(/[$,]/g, ''));
}

function statusClass(status) {
  if (/approved|paid/i.test(status)) return 'completed';
  if (/rejected|cancelled|returned|aborted/i.test(status)) return 'failed';
  return 'pending';
}

function paymentKey(payment) {
  return `${payment.account}|${payment.date}|${Number(payment.amount).toFixed(2)}|${statusClass(payment.status)}`;
}

function paymentRank(status) {
  const group = statusClass(status);
  return group === 'completed' ? 0 : group === 'pending' ? 1 : 2;
}

async function login(page, env, credential) {
  await page.goto(loginUrl, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Username:').fill(credential.username);
  await page.getByLabel('Password:').fill(credential.password);
  await Promise.all([
    page.waitForURL('**/Secure/**', { timeout: 45000 }),
    page.getByRole('button', { name: 'Sign In' }).click()
  ]);
  if (page.url().includes('/Secure/SecretQuestion.aspx')) {
    const body = await page.locator('body').innerText();
    const question = body.match(/Secret Question:\s*([^\n\r]+)/)?.[1] || body;
    await page.getByLabel('Answer:').fill(securityAnswer(env, question, credential.suffix));
    await page.getByLabel('Do not ask me security questions at this browser').check();
    await Promise.all([
      page.waitForURL('**/Secure/Home.aspx', { timeout: 45000 }),
      page.getByRole('button', { name: 'Submit' }).click()
    ]);
  }
  await page.waitForURL('**/Secure/Home.aspx', { timeout: 45000 });
}

async function dashboardData(page) {
  const lines = (await page.locator('body').innerText()).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const currentBills = [];
  for (let index = 0; index < lines.length; index += 1) {
    const accountMatch = lines[index].match(/^Account Number:\s*(\d+)$/);
    if (!accountMatch) continue;
    const account = accountMatch[1];
    const address = lines[index + 1];
    const nearby = lines.slice(index + 2, index + 9);
    const currentBalance = nearby.find((line) => line.startsWith('Current Balance:'))?.split(':').slice(1).join(':');
    const dueDate = nearby.find((line) => line.startsWith('Due Date:'))?.slice('Due Date:'.length);
    const billAmount = nearby.find((line) => line.startsWith('Bill Amount:'))?.slice('Bill Amount:'.length);
    if (address && currentBalance && dueDate && billAmount) {
      currentBills.push({ address, account, billAmount: money(billAmount), currentBalance: money(currentBalance), dueDate: monthDateToIso(dueDate) });
    }
  }

  const addresses = new Map(currentBills.map((bill) => [bill.account, bill.address]));
  const activityTexts = await page.locator('a').evaluateAll((links) => links.map((link) =>
    (link.textContent || '').replace(/\s+/g, ' ').trim()
  ).filter((text) => /Payment\d+\$/.test(text)));
  const payments = activityTexts.map((text) => {
    const match = text.match(/^([A-Z][a-z]{2}\s+\d{1,2},\s+\d{4})Payment(\d+)\$([\d,.]+)(.+)$/);
    if (!match) return null;
    return {
      address: addresses.get(match[2]) || match[2], account: match[2], date: monthDateToIso(match[1]),
      amount: money(match[3]), status: match[4].trim(), source: 'Not shown', billTotal: null,
      recordOrigin: 'Dashboard activity only', dateSource: 'Dashboard activity date'
    };
  }).filter(Boolean);
  return { currentBills, addresses, payments };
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
    for (const text of rowTexts) {
      const parts = text.split(/\t|\r?\n/).map((part) => part.trim()).filter(Boolean);
      if (parts.length < 6 || !/^\d+$/.test(parts[0])) continue;
      const account = parts[0];
      payments.push({
        address: addresses.get(account) || account, account, date: numericDateToIso(parts[3]),
        amount: money(parts[2]), status: parts[4], source: parts[5], billTotal: money(parts[1]),
        recordOrigin: 'Payment History', dateSource: 'Portal payment date'
      });
    }
  }
  return payments;
}

async function main() {
  const env = await loadEnv();
  const credentials = credentialSets(env);
  const currentBillsByAccount = new Map();
  const allDashboardPayments = [];
  const allPortalPayments = [];

  for (const credential of credentials) {
    const profileDir = path.join(sewerRoot, credential.index === 1 ? '.browser-profile' : `.browser-profile-${credential.index}`);
    const context = await chromium.launchPersistentContext(profileDir, { headless: true });
    const page = context.pages()[0] || await context.newPage();
    try {
      await login(page, env, credential);
      const dashboard = await dashboardData(page);
      for (const bill of dashboard.currentBills) currentBillsByAccount.set(bill.account, bill);
      allDashboardPayments.push(...dashboard.payments);
      allPortalPayments.push(...await paymentHistory(page, dashboard.addresses));
    } finally {
      await context.close();
    }
  }

  const merged = new Map(allPortalPayments.map((payment) => [paymentKey(payment), payment]));
  for (const payment of allDashboardPayments) {
    if (!merged.has(paymentKey(payment))) merged.set(paymentKey(payment), payment);
  }
  const payments = [...merged.values()].sort((a, b) =>
    b.date.localeCompare(a.date) || paymentRank(a.status) - paymentRank(b.status) || a.account.localeCompare(b.account)
  );
  const currentBills = [...currentBillsByAccount.values()].sort((a, b) => a.address.localeCompare(b.address));
  await fs.writeFile(dataPath, `${JSON.stringify({ updatedAt: new Date().toISOString(), currentBills, payments }, null, 2)}\n`, 'utf8');

  execFileSync(process.execPath, [builderPath], { cwd: scriptDir, stdio: 'inherit' });
  await fs.mkdir(path.dirname(targetWorkbook), { recursive: true });
  await fs.copyFile(builtWorkbook, targetWorkbook);
  console.log(`Updated ${payments.length} sewer payment records across ${currentBills.length} properties.`);
  console.log(`Workbook: ${targetWorkbook}`);
}

main().catch((error) => {
  console.error(`Update failed: ${error.message}`);
  process.exitCode = 1;
});
