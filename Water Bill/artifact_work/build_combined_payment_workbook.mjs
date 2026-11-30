import fs from 'node:fs/promises';
import { SpreadsheetFile, Workbook } from '@oai/artifact-tool';

const waterData = JSON.parse(await fs.readFile('../payment-data.json', 'utf8'));
const sewerData = JSON.parse(await fs.readFile('../../Sewer Bill/sewer-payment-data.json', 'utf8'));
if (!Array.isArray(waterData.payments) || !Array.isArray(sewerData.payments) || !Array.isArray(sewerData.currentBills)) {
  throw new Error('The water or sewer payment data is incomplete. Run both utility updaters first.');
}

const outputDir = process.env.OUTPUT_DIR || '../outputs/combined_payment_tracker';
await fs.mkdir(outputDir, { recursive: true });


const waterBills = Array.isArray(waterData.currentBills) ? waterData.currentBills : [];
if (waterBills.length === 0) {
  console.warn('Warning: payment-data.json has no current water bills; run the water payment updater first.');
}
const properties = [...new Set([
  ...(Array.isArray(waterData.accounts) ? waterData.accounts.map((item) => item.address) : []),
  ...waterBills.map((item) => item.address),
  ...sewerData.currentBills.map((item) => item.address),
  ...waterData.payments.map((item) => item.address),
  ...sewerData.payments.map((item) => item.address)
])].sort((a, b) => a.localeCompare(b));

function statusRank(status) {
  if (/approved|paid/i.test(status || '')) return 0;
  if (/authorized|pending|scheduled|processing/i.test(status || '')) return 1;
  return 2;
}

function normalizePayment(payment, utility) {
  return {
    utility,
    address: payment.address,
    account: Number(payment.account),
    date: new Date(`${payment.date}T12:00:00`),
    amount: payment.amount == null ? null : Number(payment.amount),
    status: payment.status,
    source: payment.source || 'Not shown',
    billTotal: payment.billTotal == null ? null : Number(payment.billTotal),
    recordOrigin: payment.recordOrigin,
    dateSource: payment.dateSource || (payment.recordOrigin === 'Payment History' ? 'Portal payment date' : 'Dashboard activity date')
  };
}

const waterPayments = waterData.payments.map((p) => normalizePayment(p, 'Water'))
  .sort((a, b) => b.date - a.date || statusRank(a.status) - statusRank(b.status));
const sewerPayments = sewerData.payments.map((p) => normalizePayment(p, 'Sewer'))
  .sort((a, b) => b.date - a.date || statusRank(a.status) - statusRank(b.status));
const allPayments = [...waterPayments, ...sewerPayments]
  .sort((a, b) => b.date - a.date || a.address.localeCompare(b.address) || a.utility.localeCompare(b.utility) || statusRank(a.status) - statusRank(b.status));

const currentBills = [
  ...waterBills.map((b) => ({ ...b, utility: 'Water', dataSource: 'Cleveland Water statement' })),
  ...sewerData.currentBills.map((b) => ({
    ...b,
    account: Number(b.account),
    billAmount: Number(b.billAmount),
    currentBalance: Number(b.currentBalance),
    utility: 'Sewer',
    dataSource: 'NEORSD dashboard'
  }))
].sort((a, b) => a.address.localeCompare(b.address) || a.utility.localeCompare(b.utility));

const waterUpdated = new Date(waterData.updatedAt || Date.now());
const sewerUpdated = new Date(sewerData.updatedAt || Date.now());
const combinedUpdated = new Date(Math.max(waterUpdated.getTime(), sewerUpdated.getTime()));
const updatedText = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric' }).format(combinedUpdated);

const workbook = Workbook.create();
const overview = workbook.worksheets.add('Combined Overview');
const byProperty = workbook.worksheets.add('Payments by Property');
const balances = workbook.worksheets.add('Current Balances');
const allHistory = workbook.worksheets.add('All Payment History');
const waterHistory = workbook.worksheets.add('Water History');
const sewerHistory = workbook.worksheets.add('Sewer History');
const updateLog = workbook.worksheets.add('Update Log');

const colors = {
  navy: '#16324F', teal: '#0F7B8F', tealSoft: '#D9F0F3', ink: '#18212F',
  muted: '#657286', line: '#D9E1EA', panel: '#F7FAFC', green: '#2F6F4E',
  greenSoft: '#E6F3EB', amber: '#9A4F00', amberSoft: '#FFF0DE', red: '#A33A3A',
  redSoft: '#FDE8E8', water: '#DCEEFF', sewer: '#E7E0F5', white: '#FFFFFF'
};

function styleTitle(sheet, address, title) {
  const range = sheet.getRange(address);
  range.merge();
  range.values = [[title]];
  range.format = { fill: colors.navy, font: { bold: true, color: colors.white, size: 18 }, verticalAlignment: 'center' };
  range.format.rowHeight = 32;
}

function styleHeader(range) {
  range.format = {
    fill: colors.teal,
    font: { bold: true, color: colors.white },
    verticalAlignment: 'center',
    wrapText: true,
    borders: { preset: 'outside', style: 'thin', color: colors.teal }
  };
  range.format.rowHeight = 31;
}

function addStatusFormatting(range) {
  for (const text of ['Approved', 'Paid']) {
    range.conditionalFormats.add('containsText', { text, format: { fill: colors.greenSoft, font: { color: colors.green, bold: true } } });
  }
  for (const text of ['Authorized', 'Pending', 'Balance due']) {
    range.conditionalFormats.add('containsText', { text, format: { fill: colors.amberSoft, font: { color: colors.amber, bold: true } } });
  }
  for (const text of ['Rejected', 'Cancelled', 'Aborted', 'No payment', 'Check latest']) {
    range.conditionalFormats.add('containsText', { text, format: { fill: colors.redSoft, font: { color: colors.red, bold: true } } });
  }
}

function createUtilityHistory(sheet, utility, payments, tableName) {
  styleTitle(sheet, 'A1:I1', `${utility} Payment History`);
  sheet.getRange('A2:I2').merge();
  sheet.getRange('A2').values = [[`${utility} payment records used by the combined overview. Unsuccessful attempts remain visible but are not counted as paid.`]];
  sheet.getRange('A2:I2').format = { fill: utility === 'Water' ? colors.water : colors.sewer, font: { color: colors.ink, italic: true }, wrapText: true };
  sheet.getRange('A4:I4').values = [['Address', 'Account', 'Payment Date', 'Payment Amount', 'Status', 'Source', 'Bill Total', 'Record Origin', 'Date Source']];
  styleHeader(sheet.getRange('A4:I4'));
  const rows = payments.map((p) => [p.address, p.account, p.date, p.amount, p.status, p.source, p.billTotal, p.recordOrigin, p.dateSource]);
  const lastRow = rows.length + 4;
  sheet.getRange(`A5:I${lastRow}`).values = rows;
  sheet.getRange(`B5:B${lastRow}`).format.numberFormat = '0000000000';
  sheet.getRange(`C5:C${lastRow}`).format.numberFormat = 'mmm d, yyyy';
  sheet.getRange(`D5:D${lastRow}`).format.numberFormat = '$#,##0.00';
  sheet.getRange(`G5:G${lastRow}`).format.numberFormat = '$#,##0.00';
  addStatusFormatting(sheet.getRange(`E5:E${lastRow}`));
  sheet.tables.add(`A4:I${lastRow}`, true, tableName);
  sheet.freezePanes.freezeRows(4);
  sheet.showGridLines = false;
  const widths = [29, 14, 15, 17, 14, 13, 15, 23, 23];
  widths.forEach((width, index) => { sheet.getRangeByIndexes(0, index, lastRow, 1).format.columnWidth = width; });
  return lastRow;
}

const waterLastRow = createUtilityHistory(waterHistory, 'Water', waterPayments, 'CombinedWaterHistoryTable');
const sewerLastRow = createUtilityHistory(sewerHistory, 'Sewer', sewerPayments, 'CombinedSewerHistoryTable');

// All payment history
styleTitle(allHistory, 'A1:J1', 'All Water and Sewer Payment History');
allHistory.getRange('A2:J2').merge();
allHistory.getRange('A2').values = [['Every recorded payment and payment attempt across both utilities, newest to oldest. Filter the Utility or Address columns as needed.']];
allHistory.getRange('A2:J2').format = { fill: colors.tealSoft, font: { color: colors.ink, italic: true }, wrapText: true };
allHistory.getRange('A4:J4').values = [['Utility', 'Address', 'Account', 'Payment Date', 'Payment Amount', 'Status', 'Source', 'Bill Total', 'Record Origin', 'Date Source']];
styleHeader(allHistory.getRange('A4:J4'));
const allRows = allPayments.map((p) => [p.utility, p.address, p.account, p.date, p.amount, p.status, p.source, p.billTotal, p.recordOrigin, p.dateSource]);
const allLastRow = allRows.length + 4;
allHistory.getRange(`A5:J${allLastRow}`).values = allRows;
allHistory.getRange(`C5:C${allLastRow}`).format.numberFormat = '0000000000';
allHistory.getRange(`D5:D${allLastRow}`).format.numberFormat = 'mmm d, yyyy';
allHistory.getRange(`E5:E${allLastRow}`).format.numberFormat = '$#,##0.00';
allHistory.getRange(`H5:H${allLastRow}`).format.numberFormat = '$#,##0.00';
allHistory.getRange(`A5:A${allLastRow}`).conditionalFormats.add('containsText', { text: 'Water', format: { fill: colors.water, font: { color: colors.navy, bold: true } } });
allHistory.getRange(`A5:A${allLastRow}`).conditionalFormats.add('containsText', { text: 'Sewer', format: { fill: colors.sewer, font: { color: '#5E3A87', bold: true } } });
addStatusFormatting(allHistory.getRange(`F5:F${allLastRow}`));
allHistory.tables.add(`A4:J${allLastRow}`, true, 'AllUtilityPaymentHistoryTable');
allHistory.freezePanes.freezeRows(4);
allHistory.showGridLines = false;
[12, 29, 14, 15, 17, 14, 13, 15, 23, 23].forEach((width, index) => { allHistory.getRangeByIndexes(0, index, allLastRow, 1).format.columnWidth = width; });

// Current balances
styleTitle(balances, 'A1:H1', 'Current Water and Sewer Balances');
balances.getRange('A2:H2').merge();
balances.getRange('A2').values = [['Water amounts come from the latest downloaded statements; sewer balances come from the latest NEORSD dashboard refresh.']];
balances.getRange('A2:H2').format = { fill: colors.tealSoft, font: { color: colors.ink, italic: true }, wrapText: true };
balances.getRange('A4:H4').values = [['Utility', 'Address', 'Account', 'Bill Amount', 'Current Balance', 'Due Date', 'Account Status', 'Data Source']];
styleHeader(balances.getRange('A4:H4'));
const balanceRows = currentBills.map((b) => [
  b.utility, b.address, Number(b.account), Number(b.billAmount), Number(b.currentBalance),
  new Date(`${b.dueDate}T12:00:00`), Number(b.currentBalance) > 0 ? 'Balance due' : 'Paid', b.dataSource
]);
const balancesLastRow = balanceRows.length + 4;
balances.getRange(`A5:H${balancesLastRow}`).values = balanceRows;
balances.getRange(`C5:C${balancesLastRow}`).format.numberFormat = '0000000000';
balances.getRange(`D5:E${balancesLastRow}`).format.numberFormat = '$#,##0.00';
balances.getRange(`F5:F${balancesLastRow}`).format.numberFormat = 'mmm d, yyyy';
balances.getRange(`A5:A${balancesLastRow}`).conditionalFormats.add('containsText', { text: 'Water', format: { fill: colors.water, font: { color: colors.navy, bold: true } } });
balances.getRange(`A5:A${balancesLastRow}`).conditionalFormats.add('containsText', { text: 'Sewer', format: { fill: colors.sewer, font: { color: '#5E3A87', bold: true } } });
addStatusFormatting(balances.getRange(`G5:G${balancesLastRow}`));
balances.tables.add(`A4:H${balancesLastRow}`, true, 'CombinedCurrentBalancesTable');
balances.freezePanes.freezeRows(4);
balances.showGridLines = false;
[12, 29, 14, 16, 17, 15, 16, 24].forEach((width, index) => { balances.getRangeByIndexes(0, index, balancesLastRow, 1).format.columnWidth = width; });

// Payments grouped by property
styleTitle(byProperty, 'A1:Q1', 'All Utility Payments by Property');
byProperty.getRange('A2:Q2').merge();
byProperty.getRange('A2').values = [['Water payment history is shown on the left. Sewer payment history is shown on the right.']];
byProperty.getRange('A2:Q2').format = { fill: colors.tealSoft, font: { color: colors.ink, italic: true } };
let propertyRow = 4;
for (const address of properties) {
  const propertyPayments = allPayments.filter((payment) => payment.address === address);
  const waterRows = propertyPayments.filter((payment) => payment.utility === 'Water');
  const sewerRows = propertyPayments.filter((payment) => payment.utility === 'Sewer');
  byProperty.getRange(`A${propertyRow}:Q${propertyRow}`).merge();
  byProperty.getRange(`A${propertyRow}`).values = [[`${address} - ${propertyPayments.length} payment record${propertyPayments.length === 1 ? '' : 's'}`]];
  byProperty.getRange(`A${propertyRow}:Q${propertyRow}`).format = { fill: colors.navy, font: { bold: true, color: colors.white, size: 13 } };
  byProperty.getRange(`A${propertyRow}:Q${propertyRow}`).format.rowHeight = 25;

  const sectionRow = propertyRow + 1;
  byProperty.getRange(`A${sectionRow}:H${sectionRow}`).merge();
  byProperty.getRange(`A${sectionRow}`).values = [[`Water payments (${waterRows.length} record${waterRows.length === 1 ? '' : 's'})`]];
  byProperty.getRange(`A${sectionRow}:H${sectionRow}`).format = {
    fill: colors.water,
    font: { bold: true, color: colors.navy, size: 12 },
    borders: { preset: 'outside', style: 'thin', color: colors.navy }
  };
  byProperty.getRange(`J${sectionRow}:Q${sectionRow}`).merge();
  byProperty.getRange(`J${sectionRow}`).values = [[`Sewer payments (${sewerRows.length} record${sewerRows.length === 1 ? '' : 's'})`]];
  byProperty.getRange(`J${sectionRow}:Q${sectionRow}`).format = {
    fill: colors.sewer,
    font: { bold: true, color: '#5E3A87', size: 12 },
    borders: { preset: 'outside', style: 'thin', color: '#5E3A87' }
  };
  byProperty.getRange(`A${sectionRow}:Q${sectionRow}`).format.rowHeight = 23;

  const headerRow = propertyRow + 2;
  const detailHeaders = ['Account', 'Payment Date', 'Payment Amount', 'Status', 'Source', 'Bill Total', 'Record Origin', 'Date Source'];
  byProperty.getRange(`A${headerRow}:H${headerRow}`).values = [detailHeaders];
  byProperty.getRange(`J${headerRow}:Q${headerRow}`).values = [detailHeaders];
  styleHeader(byProperty.getRange(`A${headerRow}:H${headerRow}`));
  styleHeader(byProperty.getRange(`J${headerRow}:Q${headerRow}`));

  const firstRow = propertyRow + 3;
  const writeUtilityBlock = (rows, startColumn, endColumn, accountColumn, dateColumn, amountColumn, statusColumn, billColumn, sectionColor, sectionTextColor, utility) => {
    if (rows.length === 0) {
      byProperty.getRange(`${startColumn}${firstRow}:${endColumn}${firstRow}`).merge();
      byProperty.getRange(`${startColumn}${firstRow}`).values = [[`No ${utility.toLowerCase()} payment found in the available portal history.`]];
      byProperty.getRange(`${startColumn}${firstRow}:${endColumn}${firstRow}`).format = { fill: colors.redSoft, font: { bold: true, color: colors.red } };
      return;
    }
    const values = rows.map((payment) => [
      payment.account, payment.date, payment.amount, payment.status, payment.source,
      payment.billTotal, payment.recordOrigin, payment.dateSource
    ]);
    const lastRow = firstRow + values.length - 1;
    byProperty.getRange(`${startColumn}${firstRow}:${endColumn}${lastRow}`).values = values;
    byProperty.getRange(`${accountColumn}${firstRow}:${accountColumn}${lastRow}`).format.numberFormat = '0000000000';
    byProperty.getRange(`${dateColumn}${firstRow}:${dateColumn}${lastRow}`).format.numberFormat = 'mmm d, yyyy';
    byProperty.getRange(`${amountColumn}${firstRow}:${amountColumn}${lastRow}`).format.numberFormat = '$#,##0.00';
    byProperty.getRange(`${billColumn}${firstRow}:${billColumn}${lastRow}`).format.numberFormat = '$#,##0.00';
    addStatusFormatting(byProperty.getRange(`${statusColumn}${firstRow}:${statusColumn}${lastRow}`));
    byProperty.getRange(`${startColumn}${firstRow}:${endColumn}${firstRow}`).format = {
      fill: sectionColor,
      font: { bold: true, color: colors.ink },
      borders: { preset: 'outside', style: 'thin', color: sectionTextColor }
    };
  };

  writeUtilityBlock(waterRows, 'A', 'H', 'A', 'B', 'C', 'D', 'F', colors.water, colors.navy, 'Water');
  writeUtilityBlock(sewerRows, 'J', 'Q', 'J', 'K', 'L', 'M', 'O', colors.sewer, '#5E3A87', 'Sewer');
  propertyRow = firstRow + Math.max(waterRows.length, sewerRows.length, 1) + 1;
}
byProperty.freezePanes.freezeRows(2);
byProperty.showGridLines = false;
const utilityBlockWidths = [14, 15, 17, 14, 13, 15, 23, 23];
utilityBlockWidths.forEach((width, index) => { byProperty.getRangeByIndexes(0, index, propertyRow, 1).format.columnWidth = width; });
byProperty.getRangeByIndexes(0, 8, propertyRow, 1).format.columnWidth = 3;
utilityBlockWidths.forEach((width, index) => { byProperty.getRangeByIndexes(0, index + 9, propertyRow, 1).format.columnWidth = width; });

// Formula-driven combined overview
styleTitle(overview, 'A1:N1', 'Water + Sewer Payments Overview');
overview.getRange('A2:N2').merge();
overview.getRange('A2').values = [[`One master view for all ${properties.length} properties, updated ${updatedText}. Detailed payment attempts remain available on the history tabs.`]];
overview.getRange('A2:N2').format = { fill: colors.tealSoft, font: { color: colors.ink, italic: true }, wrapText: true };
const cardLabels = ['Properties', 'Total Current Balance', 'Water Paid History', 'Sewer Paid History', 'Combined Paid History', 'Payment Records', 'Needs Review'];
for (let i = 0; i < cardLabels.length; i += 1) {
  const startCol = i * 2;
  const labelRange = overview.getRangeByIndexes(3, startCol, 1, 2);
  const valueRange = overview.getRangeByIndexes(4, startCol, 1, 2);
  labelRange.merge();
  labelRange.values = [[cardLabels[i]]];
  labelRange.format = { fill: colors.panel, font: { bold: true, color: colors.muted }, horizontalAlignment: 'center', borders: { preset: 'outside', style: 'thin', color: colors.line } };
  valueRange.merge();
  valueRange.format = { fill: colors.white, font: { bold: true, color: colors.ink, size: 15 }, horizontalAlignment: 'center', borders: { preset: 'outside', style: 'thin', color: colors.line } };
}
const overviewFirstRow = 8;
const overviewLastRow = overviewFirstRow + properties.length - 1;
overview.getRange('A5').formulas = [[`=COUNTA(A${overviewFirstRow}:A${overviewLastRow})`]];
overview.getRange('C5').formulas = [[`=SUM('Current Balances'!$E$5:$E$${balancesLastRow})`]];
overview.getRange('E5').formulas = [[`=SUMIFS('Water History'!$D$5:$D$${waterLastRow},'Water History'!$E$5:$E$${waterLastRow},"Approved")+SUMIFS('Water History'!$D$5:$D$${waterLastRow},'Water History'!$E$5:$E$${waterLastRow},"Paid")`]];
overview.getRange('G5').formulas = [[`=SUMIFS('Sewer History'!$D$5:$D$${sewerLastRow},'Sewer History'!$E$5:$E$${sewerLastRow},"Approved")+SUMIFS('Sewer History'!$D$5:$D$${sewerLastRow},'Sewer History'!$E$5:$E$${sewerLastRow},"Paid")`]];
overview.getRange('I5').formulas = [['=E5+G5']];
overview.getRange('K5').formulas = [[`=COUNTA('All Payment History'!$A$5:$A$${allLastRow})`]];
overview.getRange('M5').formulas = [[`=COUNTIF(N${overviewFirstRow}:N${overviewLastRow},"<>Current")`]];
overview.getRange('C5:J5').format.numberFormat = '$#,##0.00';
overview.getRange('A5:B5').format.numberFormat = '0';
overview.getRange('K5:N5').format.numberFormat = '0';

overview.getRange('A7:N7').values = [[
  'Address', 'Water Balance', 'Sewer Balance', 'Total Balance', 'Water Latest Date', 'Water Amount', 'Water Status',
  'Sewer Latest Date', 'Sewer Amount', 'Sewer Status', 'Water Paid Total', 'Sewer Paid Total', 'Combined Paid', 'Review'
]];
styleHeader(overview.getRange('A7:N7'));
overview.getRange(`A${overviewFirstRow}:A${overviewLastRow}`).values = properties.map((address) => [address]);
for (let row = overviewFirstRow; row <= overviewLastRow; row += 1) {
  overview.getRange(`B${row}`).formulas = [[`=SUMIFS('Current Balances'!$E$5:$E$${balancesLastRow},'Current Balances'!$A$5:$A$${balancesLastRow},"Water",'Current Balances'!$B$5:$B$${balancesLastRow},A${row})`]];
  overview.getRange(`C${row}`).formulas = [[`=SUMIFS('Current Balances'!$E$5:$E$${balancesLastRow},'Current Balances'!$A$5:$A$${balancesLastRow},"Sewer",'Current Balances'!$B$5:$B$${balancesLastRow},A${row})`]];
  overview.getRange(`D${row}`).formulas = [[`=B${row}+C${row}`]];
  overview.getRange(`E${row}`).formulas = [[`=IFERROR(INDEX('Water History'!$C$5:$C$${waterLastRow},MATCH(A${row},'Water History'!$A$5:$A$${waterLastRow},0)),"")`]];
  overview.getRange(`F${row}`).formulas = [[`=IFERROR(INDEX('Water History'!$D$5:$D$${waterLastRow},MATCH(A${row},'Water History'!$A$5:$A$${waterLastRow},0)),"")`]];
  overview.getRange(`G${row}`).formulas = [[`=IFERROR(INDEX('Water History'!$E$5:$E$${waterLastRow},MATCH(A${row},'Water History'!$A$5:$A$${waterLastRow},0)),"No payment found")`]];
  overview.getRange(`H${row}`).formulas = [[`=IFERROR(INDEX('Sewer History'!$C$5:$C$${sewerLastRow},MATCH(A${row},'Sewer History'!$A$5:$A$${sewerLastRow},0)),"")`]];
  overview.getRange(`I${row}`).formulas = [[`=IFERROR(INDEX('Sewer History'!$D$5:$D$${sewerLastRow},MATCH(A${row},'Sewer History'!$A$5:$A$${sewerLastRow},0)),"")`]];
  overview.getRange(`J${row}`).formulas = [[`=IFERROR(INDEX('Sewer History'!$E$5:$E$${sewerLastRow},MATCH(A${row},'Sewer History'!$A$5:$A$${sewerLastRow},0)),"No payment found")`]];
  overview.getRange(`K${row}`).formulas = [[`=SUMIFS('Water History'!$D$5:$D$${waterLastRow},'Water History'!$A$5:$A$${waterLastRow},A${row},'Water History'!$E$5:$E$${waterLastRow},"Approved")+SUMIFS('Water History'!$D$5:$D$${waterLastRow},'Water History'!$A$5:$A$${waterLastRow},A${row},'Water History'!$E$5:$E$${waterLastRow},"Paid")`]];
  overview.getRange(`L${row}`).formulas = [[`=SUMIFS('Sewer History'!$D$5:$D$${sewerLastRow},'Sewer History'!$A$5:$A$${sewerLastRow},A${row},'Sewer History'!$E$5:$E$${sewerLastRow},"Approved")+SUMIFS('Sewer History'!$D$5:$D$${sewerLastRow},'Sewer History'!$A$5:$A$${sewerLastRow},A${row},'Sewer History'!$E$5:$E$${sewerLastRow},"Paid")`]];
  overview.getRange(`M${row}`).formulas = [[`=K${row}+L${row}`]];
  overview.getRange(`N${row}`).formulas = [[`=IF(OR(G${row}="No payment found",J${row}="No payment found"),"Payment history missing",IF(OR(G${row}="Rejected",G${row}="Cancelled",G${row}="Aborted",J${row}="Rejected",J${row}="Cancelled",J${row}="Aborted"),"Check latest attempt",IF(D${row}>0,"Balance due","Current")))`]];
}
overview.getRange(`B${overviewFirstRow}:D${overviewLastRow}`).format.numberFormat = '$#,##0.00';
overview.getRange(`E${overviewFirstRow}:E${overviewLastRow}`).format.numberFormat = 'mmm d, yyyy';
overview.getRange(`F${overviewFirstRow}:F${overviewLastRow}`).format.numberFormat = '$#,##0.00';
overview.getRange(`H${overviewFirstRow}:H${overviewLastRow}`).format.numberFormat = 'mmm d, yyyy';
overview.getRange(`I${overviewFirstRow}:I${overviewLastRow}`).format.numberFormat = '$#,##0.00';
overview.getRange(`K${overviewFirstRow}:M${overviewLastRow}`).format.numberFormat = '$#,##0.00';
addStatusFormatting(overview.getRange(`G${overviewFirstRow}:G${overviewLastRow}`));
addStatusFormatting(overview.getRange(`J${overviewFirstRow}:J${overviewLastRow}`));
addStatusFormatting(overview.getRange(`N${overviewFirstRow}:N${overviewLastRow}`));
overview.tables.add(`A7:N${overviewLastRow}`, true, 'CombinedPaymentOverviewTable');
overview.freezePanes.freezeRows(7);
overview.showGridLines = false;
[29, 15, 15, 15, 16, 14, 14, 16, 14, 14, 16, 16, 16, 22].forEach((width, index) => { overview.getRangeByIndexes(0, index, 15, 1).format.columnWidth = width; });
const noteStartRow = overviewLastRow + 2;
overview.getRange(`A${noteStartRow}:N${noteStartRow + 1}`).merge();
overview.getRange(`A${noteStartRow}`).values = [['Use the combined updater to refresh both portals and rebuild this same master workbook with future payment dates and balances.']];
overview.getRange(`A${noteStartRow}:N${noteStartRow + 1}`).format = { fill: colors.tealSoft, font: { color: colors.ink, italic: true }, wrapText: true, borders: { preset: 'outside', style: 'thin', color: colors.line } };

// Update log
styleTitle(updateLog, 'A1:D1', 'Combined Payment Tracker Update Log');
updateLog.getRange('A2:D2').merge();
updateLog.getRange('A2').values = [['This log shows the source refresh dates used to build the combined workbook.']];
updateLog.getRange('A2:D2').format = { fill: colors.tealSoft, font: { color: colors.ink, italic: true } };
updateLog.getRange('A4:D4').values = [['Update Date', 'Change', 'Data Source', 'Notes']];
styleHeader(updateLog.getRange('A4:D4'));
updateLog.getRange('A5:D7').values = [
  [waterUpdated, 'Water payment history refreshed', 'Cleveland Water portal', `${waterPayments.length} water payment records included.`],
  [sewerUpdated, 'Sewer payment history refreshed', 'NEORSD portal', `${sewerPayments.length} sewer payment records included.`],
  [combinedUpdated, 'Combined workbook rebuilt', 'Water + sewer trackers', `${allPayments.length} total records across ${properties.length} properties.`]
];
updateLog.getRange('A5:A7').format.numberFormat = 'mmm d, yyyy';
updateLog.getRange('A5:D7').format.wrapText = true;
updateLog.tables.add('A4:D7', true, 'CombinedUpdateLogTable');
updateLog.showGridLines = false;
[16, 32, 24, 52].forEach((width, index) => { updateLog.getRangeByIndexes(0, index, 7, 1).format.columnWidth = width; });

const previews = [
  ['Combined Overview', 'combined-overview-preview.png', 0.95],
  ['Payments by Property', 'payments-by-property-preview.png', 0.6],
  ['Current Balances', 'current-balances-preview.png', 1.1],
  ['All Payment History', 'all-payment-history-preview.png', 0.8],
  ['Water History', 'water-history-preview.png', 0.9],
  ['Sewer History', 'sewer-history-preview.png', 0.85],
  ['Update Log', 'update-log-preview.png', 1.1]
];
workbook.recalculate();
for (const [sheetName, filename, scale] of previews) {
  const preview = await workbook.render({ sheetName, autoCrop: 'all', scale, format: 'png' });
  await fs.writeFile(`${outputDir}/${filename}`, new Uint8Array(await preview.arrayBuffer()));
}

console.log((await workbook.inspect({ kind: 'table', range: `Combined Overview!A1:N${overviewLastRow}`, include: 'values,formulas', tableMaxRows: 20, tableMaxCols: 16, maxChars: 12000 })).ndjson);
console.log((await workbook.inspect({ kind: 'table', range: `Payments by Property!A1:Q${propertyRow - 1}`, include: 'values,formulas', tableMaxRows: 100, tableMaxCols: 17, maxChars: 24000 })).ndjson);
console.log((await workbook.inspect({ kind: 'table', range: `Current Balances!A1:H${balancesLastRow}`, include: 'values,formulas', tableMaxRows: 16, tableMaxCols: 10, maxChars: 8000 })).ndjson);
console.log((await workbook.inspect({ kind: 'match', searchTerm: '#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!', options: { useRegex: true, maxResults: 300 }, summary: 'final formula error scan' })).ndjson);

const output = await SpreadsheetFile.exportXlsx(workbook);
const outputPath = `${outputDir}/combined-utility-payment-tracker.xlsx`;
await output.save(outputPath);
console.log(`OUTPUT=${outputPath}`);
