import fs from 'node:fs/promises';
import { SpreadsheetFile, Workbook } from '@oai/artifact-tool';

const data = JSON.parse(await fs.readFile('../sewer-payment-data.json', 'utf8'));
if (!Array.isArray(data.payments) || !Array.isArray(data.currentBills)) {
  throw new Error('sewer-payment-data.json is missing payments or currentBills.');
}

const updatedAt = new Date(data.updatedAt || Date.now());
const lastUpdatedText = new Intl.DateTimeFormat('en-US', {
  month: 'long', day: 'numeric', year: 'numeric'
}).format(updatedAt);
function paymentRank(status) {
  if (/approved|paid/i.test(status)) return 0;
  if (/authorized|pending|scheduled|processing/i.test(status)) return 1;
  return 2;
}
const payments = data.payments.map((payment) => ({
  ...payment,
  accountNumber: Number(payment.account),
  paymentDate: new Date(`${payment.date}T12:00:00`)
})).sort((a, b) => b.paymentDate - a.paymentDate || paymentRank(a.status) - paymentRank(b.status));
const currentBills = data.currentBills.map((bill) => ({
  ...bill,
  accountNumber: Number(bill.account),
  due: new Date(`${bill.dueDate}T12:00:00`)
}));
const historyLastRow = payments.length + 4;

const outputDir = '../outputs/sewer_payment_tracker';
await fs.mkdir(outputDir, { recursive: true });

const workbook = Workbook.create();
const overview = workbook.worksheets.add('Overview');
const byProperty = workbook.worksheets.add('Payments by Property');
const updateLog = workbook.worksheets.add('Update Log');
const bills = workbook.worksheets.add('Current Bills');
const history = workbook.worksheets.add('Payment History');

const colors = {
  navy: '#16324F', teal: '#0F7B8F', tealSoft: '#D9F0F3', ink: '#18212F',
  muted: '#657286', line: '#D9E1EA', panel: '#F7FAFC', green: '#2F6F4E',
  greenSoft: '#E6F3EB', amber: '#9A4F00', amberSoft: '#FFF0DE', red: '#A33A3A',
  redSoft: '#FDE8E8', white: '#FFFFFF'
};

function styleTitle(sheet, rangeAddress, title) {
  const range = sheet.getRange(rangeAddress);
  range.merge();
  range.values = [[title]];
  range.format = {
    fill: colors.navy,
    font: { bold: true, color: colors.white, size: 18 },
    verticalAlignment: 'center'
  };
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
  range.format.rowHeight = 30;
}

function addStatusFormatting(range) {
  range.conditionalFormats.add('containsText', { text: 'Approved', format: { fill: colors.greenSoft, font: { color: colors.green, bold: true } } });
  range.conditionalFormats.add('containsText', { text: 'Paid', format: { fill: colors.greenSoft, font: { color: colors.green, bold: true } } });
  range.conditionalFormats.add('containsText', { text: 'Authorized', format: { fill: colors.amberSoft, font: { color: colors.amber, bold: true } } });
  range.conditionalFormats.add('containsText', { text: 'Pending', format: { fill: colors.amberSoft, font: { color: colors.amber, bold: true } } });
  range.conditionalFormats.add('containsText', { text: 'Rejected', format: { fill: colors.redSoft, font: { color: colors.red, bold: true } } });
  range.conditionalFormats.add('containsText', { text: 'Cancelled', format: { fill: colors.redSoft, font: { color: colors.red, bold: true } } });
  range.conditionalFormats.add('containsText', { text: 'No payment', format: { fill: colors.redSoft, font: { color: colors.red, bold: true } } });
}

// Payment History
styleTitle(history, 'A1:I1', 'Sewer Payment History');
history.getRange('A2:I2').merge();
history.getRange('A2').values = [['Running master payment log from the NEORSD portal. Rejected and cancelled attempts are retained but are not counted as completed payments.']];
history.getRange('A2:I2').format = { fill: colors.tealSoft, font: { color: colors.ink, italic: true }, wrapText: true };
history.getRange('A4:I4').values = [['Address', 'Account', 'Payment Date', 'Payment Amount', 'Status', 'Source', 'Bill Total', 'Record Origin', 'Date Source']];
styleHeader(history.getRange('A4:I4'));
const historyRows = payments.map((payment) => [
  payment.address, payment.accountNumber, payment.paymentDate, Number(payment.amount), payment.status,
  payment.source || 'Not shown', payment.billTotal == null ? null : Number(payment.billTotal),
  payment.recordOrigin, payment.dateSource
]);
history.getRange(`A5:I${historyLastRow}`).values = historyRows;
history.getRange(`B5:B${historyLastRow}`).format.numberFormat = '0000000000';
history.getRange(`C5:C${historyLastRow}`).format.numberFormat = 'mmm d, yyyy';
history.getRange(`D5:D${historyLastRow}`).format.numberFormat = '$#,##0.00';
history.getRange(`G5:G${historyLastRow}`).format.numberFormat = '$#,##0.00';
addStatusFormatting(history.getRange(`E5:E${historyLastRow}`));
history.tables.add(`A4:I${historyLastRow}`, true, 'SewerPaymentHistoryTable');
history.freezePanes.freezeRows(4);
history.showGridLines = false;
history.getRange('A:A').format.columnWidth = 30;
history.getRange('B:B').format.columnWidth = 14;
history.getRange('C:C').format.columnWidth = 15;
history.getRange('D:D').format.columnWidth = 17;
history.getRange('E:E').format.columnWidth = 14;
history.getRange('F:F').format.columnWidth = 13;
history.getRange('G:G').format.columnWidth = 15;
history.getRange('H:H').format.columnWidth = 23;
history.getRange('I:I').format.columnWidth = 23;

// Payments grouped by property
styleTitle(byProperty, 'A1:G1', 'All Sewer Payments by Property');
byProperty.getRange('A2:G2').merge();
byProperty.getRange('A2').values = [['Properties are ordered by latest payment date; every payment and payment attempt is listed newest to oldest.']];
byProperty.getRange('A2:G2').format = { fill: colors.tealSoft, font: { color: colors.ink, italic: true }, wrapText: true };

const latestByAccount = new Map();
for (const payment of payments) {
  if (!latestByAccount.has(payment.account)) latestByAccount.set(payment.account, payment.paymentDate);
}
const propertyOrder = [...currentBills].sort((a, b) =>
  (latestByAccount.get(b.account)?.getTime() || 0) - (latestByAccount.get(a.account)?.getTime() || 0)
);

let propertyRow = 4;
for (const bill of propertyOrder) {
  const rows = payments.filter((payment) => payment.account === bill.account);
  byProperty.getRange(`A${propertyRow}:G${propertyRow}`).merge();
  byProperty.getRange(`A${propertyRow}`).values = [[`${bill.address}  |  Account ${bill.account}  |  ${rows.length} payment record${rows.length === 1 ? '' : 's'}`]];
  byProperty.getRange(`A${propertyRow}:G${propertyRow}`).format = { fill: colors.navy, font: { bold: true, color: colors.white, size: 13 } };
  byProperty.getRange(`A${propertyRow}:G${propertyRow}`).format.rowHeight = 25;

  const headerRow = propertyRow + 1;
  byProperty.getRange(`A${headerRow}:G${headerRow}`).values = [['Payment Date', 'Payment Amount', 'Status', 'Source', 'Bill Total', 'Record Origin', 'Date Source']];
  styleHeader(byProperty.getRange(`A${headerRow}:G${headerRow}`));
  const firstDataRow = propertyRow + 2;
  if (rows.length === 0) {
    byProperty.getRange(`A${firstDataRow}:G${firstDataRow}`).merge();
    byProperty.getRange(`A${firstDataRow}`).values = [['No payment found in the available NEORSD portal history.']];
    byProperty.getRange(`A${firstDataRow}:G${firstDataRow}`).format = { fill: colors.redSoft, font: { bold: true, color: colors.red } };
    propertyRow = firstDataRow + 2;
    continue;
  }
  const groupedRows = rows.map((payment) => [
    payment.paymentDate, Number(payment.amount), payment.status, payment.source || 'Not shown',
    payment.billTotal == null ? null : Number(payment.billTotal), payment.recordOrigin, payment.dateSource
  ]);
  const lastDataRow = firstDataRow + groupedRows.length - 1;
  byProperty.getRange(`A${firstDataRow}:G${lastDataRow}`).values = groupedRows;
  byProperty.getRange(`A${firstDataRow}:A${lastDataRow}`).format.numberFormat = 'mmm d, yyyy';
  byProperty.getRange(`B${firstDataRow}:B${lastDataRow}`).format.numberFormat = '$#,##0.00';
  byProperty.getRange(`E${firstDataRow}:E${lastDataRow}`).format.numberFormat = '$#,##0.00';
  addStatusFormatting(byProperty.getRange(`C${firstDataRow}:C${lastDataRow}`));
  byProperty.getRange(`A${firstDataRow}:G${firstDataRow}`).format = { fill: colors.tealSoft, font: { bold: true, color: colors.ink }, borders: { preset: 'outside', style: 'thin', color: colors.teal } };
  propertyRow = lastDataRow + 2;
}
byProperty.freezePanes.freezeRows(2);
byProperty.showGridLines = false;
byProperty.getRange('A:A').format.columnWidth = 17;
byProperty.getRange('B:B').format.columnWidth = 17;
byProperty.getRange('C:C').format.columnWidth = 15;
byProperty.getRange('D:D').format.columnWidth = 14;
byProperty.getRange('E:E').format.columnWidth = 15;
byProperty.getRange('F:F').format.columnWidth = 24;
byProperty.getRange('G:G').format.columnWidth = 23;

// Current Bills
styleTitle(bills, 'A1:G1', 'Current Sewer Account Snapshot');
bills.getRange('A2:G2').merge();
bills.getRange('A2').values = [['Live NEORSD dashboard balances captured during the latest updater run.']];
bills.getRange('A2:G2').format = { fill: colors.tealSoft, font: { color: colors.ink, italic: true } };
bills.getRange('A4:G4').values = [['Address', 'Account', 'Bill Amount', 'Current Balance', 'Due Date', 'Account Status', 'Data Source']];
styleHeader(bills.getRange('A4:G4'));
const billRows = currentBills.map((bill) => [
  bill.address, bill.accountNumber, Number(bill.billAmount), Number(bill.currentBalance), bill.due,
  Number(bill.currentBalance) <= 0 ? 'Paid' : 'Balance due', 'NEORSD dashboard'
]);
const billsLastRow = billRows.length + 4;
bills.getRange(`A5:G${billsLastRow}`).values = billRows;
bills.getRange(`B5:B${billsLastRow}`).format.numberFormat = '0000000000';
bills.getRange(`C5:D${billsLastRow}`).format.numberFormat = '$#,##0.00';
bills.getRange(`E5:E${billsLastRow}`).format.numberFormat = 'mmm d, yyyy';
bills.getRange(`F5:F${billsLastRow}`).conditionalFormats.add('containsText', { text: 'Balance due', format: { fill: colors.amberSoft, font: { color: colors.amber, bold: true } } });
bills.tables.add(`A4:G${billsLastRow}`, true, 'CurrentSewerBillsTable');
bills.freezePanes.freezeRows(4);
bills.showGridLines = false;
bills.getRange('A:A').format.columnWidth = 30;
bills.getRange('B:B').format.columnWidth = 14;
bills.getRange('C:D').format.columnWidth = 17;
bills.getRange('E:E').format.columnWidth = 16;
bills.getRange('F:F').format.columnWidth = 16;
bills.getRange('G:G').format.columnWidth = 22;

// Update Log
styleTitle(updateLog, 'A1:D1', 'Sewer Payment Tracker Update Log');
updateLog.getRange('A2:D2').merge();
updateLog.getRange('A2').values = [['Each updater run refreshes current balances, payment dates, amounts, and statuses from NEORSD.']];
updateLog.getRange('A2:D2').format = { fill: colors.tealSoft, font: { color: colors.ink, italic: true } };
updateLog.getRange('A4:D4').values = [['Update Date', 'Change', 'Data Source', 'Notes']];
styleHeader(updateLog.getRange('A4:D4'));
updateLog.getRange('A5:D5').values = [[updatedAt, 'Portal payment history refreshed', 'NEORSD portal', `Tracker rebuilt with ${payments.length} payment records.`]];
updateLog.getRange('A5').format.numberFormat = 'mmm d, yyyy';
updateLog.tables.add('A4:D5', true, 'SewerUpdateLogTable');
updateLog.showGridLines = false;
updateLog.getRange('A:A').format.columnWidth = 16;
updateLog.getRange('B:B').format.columnWidth = 31;
updateLog.getRange('C:C').format.columnWidth = 22;
updateLog.getRange('D:D').format.columnWidth = 55;

// Overview
styleTitle(overview, 'A1:J1', 'Sewer Payments Overview');
overview.getRange('A2:J2').merge();
overview.getRange('A2').values = [[`Running master tracker - updated ${lastUpdatedText}. Current balances and payment history come from NEORSD.`]];
overview.getRange('A2:J2').format = { fill: colors.tealSoft, font: { color: colors.ink, italic: true }, wrapText: true };
const cardLabels = [['Properties'], ['Current Balance'], ['Paid / Approved History'], ['Pending / Authorized'], ['No Payment Found']];
const labelRanges = ['A4:B4', 'C4:D4', 'E4:F4', 'G4:H4', 'I4:J4'];
const valueRanges = ['A5:B5', 'C5:D5', 'E5:F5', 'G5:H5', 'I5:J5'];
for (let i = 0; i < cardLabels.length; i += 1) {
  overview.getRange(labelRanges[i]).merge();
  overview.getRange(labelRanges[i]).values = cardLabels[i];
  overview.getRange(labelRanges[i]).format = { fill: colors.panel, font: { bold: true, color: colors.muted }, horizontalAlignment: 'center', borders: { preset: 'outside', style: 'thin', color: colors.line } };
  overview.getRange(valueRanges[i]).merge();
  overview.getRange(valueRanges[i]).format = { fill: colors.white, font: { bold: true, color: colors.ink, size: 16 }, horizontalAlignment: 'center', borders: { preset: 'outside', style: 'thin', color: colors.line } };
}
const overviewFirstRow = 8;
const overviewLastRow = overviewFirstRow + currentBills.length - 1;
overview.getRange('A5').formulas = [[`=COUNTA(A${overviewFirstRow}:A${overviewLastRow})`]];
overview.getRange('C5').formulas = [[`=SUM(C${overviewFirstRow}:C${overviewLastRow})`]];
overview.getRange('E5').formulas = [[`=SUMIFS('Payment History'!$D$5:$D$${historyLastRow},'Payment History'!$E$5:$E$${historyLastRow},"Approved")+SUMIFS('Payment History'!$D$5:$D$${historyLastRow},'Payment History'!$E$5:$E$${historyLastRow},"Paid")`]];
overview.getRange('G5').formulas = [[`=SUMIFS('Payment History'!$D$5:$D$${historyLastRow},'Payment History'!$E$5:$E$${historyLastRow},"Authorized")+SUMIFS('Payment History'!$D$5:$D$${historyLastRow},'Payment History'!$E$5:$E$${historyLastRow},"Pending")`]];
overview.getRange('I5').formulas = [[`=COUNTIF(H${overviewFirstRow}:H${overviewLastRow},"No payment found")`]];
overview.getRange('C5:H5').format.numberFormat = '$#,##0.00';

overview.getRange('A7:J7').values = [['Address', 'Account', 'Current Balance', 'Due Date', 'Latest Payment Date', 'Latest Amount', 'Latest Status', 'Action', 'Paid / Approved Total', 'Records']];
styleHeader(overview.getRange('A7:J7'));
overview.getRange(`A${overviewFirstRow}:B${overviewLastRow}`).values = currentBills.map((bill) => [bill.address, bill.accountNumber]);
overview.getRange(`B${overviewFirstRow}:B${overviewLastRow}`).format.numberFormat = '0000000000';
for (let row = overviewFirstRow; row <= overviewLastRow; row += 1) {
  overview.getRange(`C${row}`).formulas = [[`=IFERROR(INDEX('Current Bills'!$D$5:$D$${billsLastRow},MATCH(B${row},'Current Bills'!$B$5:$B$${billsLastRow},0)),"")`]];
  overview.getRange(`D${row}`).formulas = [[`=IFERROR(INDEX('Current Bills'!$E$5:$E$${billsLastRow},MATCH(B${row},'Current Bills'!$B$5:$B$${billsLastRow},0)),"")`]];
  overview.getRange(`E${row}`).formulas = [[`=IFERROR(INDEX('Payment History'!$C$5:$C$${historyLastRow},MATCH(B${row},'Payment History'!$B$5:$B$${historyLastRow},0)),"")`]];
  overview.getRange(`F${row}`).formulas = [[`=IFERROR(INDEX('Payment History'!$D$5:$D$${historyLastRow},MATCH(B${row},'Payment History'!$B$5:$B$${historyLastRow},0)),"")`]];
  overview.getRange(`G${row}`).formulas = [[`=IFERROR(INDEX('Payment History'!$E$5:$E$${historyLastRow},MATCH(B${row},'Payment History'!$B$5:$B$${historyLastRow},0)),"")`]];
  overview.getRange(`H${row}`).formulas = [[`=IF(G${row}="","No payment found",IF(OR(G${row}="Rejected",G${row}="Cancelled"),"Latest attempt failed",IF(OR(G${row}="Authorized",G${row}="Pending"),"Monitor - pending","Payment on record")))`]];
  overview.getRange(`I${row}`).formulas = [[`=SUMIFS('Payment History'!$D$5:$D$${historyLastRow},'Payment History'!$B$5:$B$${historyLastRow},B${row},'Payment History'!$E$5:$E$${historyLastRow},"Approved")+SUMIFS('Payment History'!$D$5:$D$${historyLastRow},'Payment History'!$B$5:$B$${historyLastRow},B${row},'Payment History'!$E$5:$E$${historyLastRow},"Paid")`]];
  overview.getRange(`J${row}`).formulas = [[`=COUNTIF('Payment History'!$B$5:$B$${historyLastRow},B${row})`]];
}
overview.getRange(`C${overviewFirstRow}:C${overviewLastRow}`).format.numberFormat = '$#,##0.00';
overview.getRange(`D${overviewFirstRow}:E${overviewLastRow}`).format.numberFormat = 'mmm d, yyyy';
overview.getRange(`F${overviewFirstRow}:F${overviewLastRow}`).format.numberFormat = '$#,##0.00';
overview.getRange(`I${overviewFirstRow}:I${overviewLastRow}`).format.numberFormat = '$#,##0.00';
addStatusFormatting(overview.getRange(`G${overviewFirstRow}:H${overviewLastRow}`));
overview.tables.add(`A7:J${overviewLastRow}`, true, 'SewerPaymentOverviewTable');
overview.freezePanes.freezeRows(7);
overview.showGridLines = false;
overview.getRange('A:A').format.columnWidth = 28;
overview.getRange('B:B').format.columnWidth = 14;
overview.getRange('C:C').format.columnWidth = 17;
overview.getRange('D:E').format.columnWidth = 16;
overview.getRange('F:F').format.columnWidth = 15;
overview.getRange('G:G').format.columnWidth = 14;
overview.getRange('H:H').format.columnWidth = 20;
overview.getRange('I:I').format.columnWidth = 19;
overview.getRange('J:J').format.columnWidth = 10;
const noteStartRow = overviewLastRow + 2;
overview.getRange(`A${noteStartRow}:J${noteStartRow + 1}`).merge();
overview.getRange(`A${noteStartRow}`).values = [['Double-click the sewer updater BAT to refresh this same workbook with future NEORSD payment dates and status changes.']];
overview.getRange(`A${noteStartRow}:J${noteStartRow + 1}`).format = { fill: colors.tealSoft, font: { color: colors.ink, italic: true }, wrapText: true, borders: { preset: 'outside', style: 'thin', color: colors.line } };

const previews = [
  ['Overview', 'overview-preview.png', 1.3],
  ['Payments by Property', 'payments-by-property-preview.png', 1.0],
  ['Update Log', 'update-log-preview.png', 1.2],
  ['Current Bills', 'current-bills-preview.png', 1.2],
  ['Payment History', 'payment-history-preview.png', 0.9]
];
for (const [sheetName, filename, scale] of previews) {
  const preview = await workbook.render({ sheetName, autoCrop: 'all', scale, format: 'png' });
  await fs.writeFile(`${outputDir}/${filename}`, new Uint8Array(await preview.arrayBuffer()));
}

console.log((await workbook.inspect({ kind: 'table', range: `Overview!A1:J${overviewLastRow}`, include: 'values,formulas', tableMaxRows: 20, tableMaxCols: 12 })).ndjson);
console.log((await workbook.inspect({ kind: 'table', range: `Payments by Property!A1:G${propertyRow - 1}`, include: 'values,formulas', tableMaxRows: 70, tableMaxCols: 9 })).ndjson);
console.log((await workbook.inspect({ kind: 'match', searchTerm: '#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A', options: { useRegex: true, maxResults: 100 }, summary: 'final formula error scan' })).ndjson);

const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(`${outputDir}/sewer-payment-tracker.xlsx`);
console.log(`OUTPUT=${outputDir}/sewer-payment-tracker.xlsx`);
