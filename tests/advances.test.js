import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceOutstanding, advancePaid, cashTotals } from '../src/advances.js';
import { renderApp } from '../src/views.js';

const expense = { id: 't1', account_id: 'a', transaction_date: '2026-12-01', kind: 'debit', category: 'Material', amount: 500000, is_advance: true, requester: 'Ali' };
const payments = [ { id: 'p1', transaction_id: 't1', payment_date: '2027-01-05', amount: 200000 }, { id: 'p2', transaction_id: 't1', payment_date: '2027-02-05', amount: 300000 } ];
const state = { configured: true, session: { user: { email: 'a@example.com' } }, profile: { workspace_id: 'w', role: 'staff' }, month: '2026-12', today: '2026-12-03', tab: 'cashflow', transactions: [expense], reimbursements: payments, cashbooks: [{ id: 'a', name: 'Kas', opening_balance: 1000000, opening_balance_date: '2026-01-01' }], selectedCashbookId: 'a', category: '', kind: '', search: '', busy: false, modal: null };

test('advance and partial reimbursements respect period and account', () => {
  assert.equal(advanceOutstanding([expense], payments, '2026-12-31', 'a'), 500000);
  assert.equal(advanceOutstanding([expense], payments, '2027-01-31', 'a'), 300000);
  assert.equal(advanceOutstanding([expense], payments, '2027-02-28', 'a'), 0);
  assert.equal(advanceOutstanding([expense], payments, '2027-01-31', 'other'), 0);
  assert.equal(advancePaid(expense, payments, '2027-01-31'), 200000);
  assert.equal(advanceOutstanding([expense], [payments[1]], '2027-02-28', 'a'), 200000);
});

test('cash flow excludes personal spending and includes reimbursement once', () => {
  assert.deepEqual(cashTotals([expense]), { income: 0, expense: 0, net: 0 });
  assert.deepEqual(cashTotals([], [payments[0]]), { income: 0, expense: 200000, net: -200000 });
  assert.deepEqual(cashTotals([{ kind: 'debit', amount: 50000 }, { kind: 'credit', amount: 100000 }], [payments[0]]), { income: 100000, expense: 250000, net: -150000 });
});

test('cashflow page shows original category and historical outstanding without counting future payments', () => {
  const html = renderApp(state);
  assert.match(html, /Material/);
  assert.match(html, /DANA TALANGAN BELUM DIGANTI/);
  assert.match(html, /500\.000,00/);
  assert.match(html, /1\.000\.000,00/);
  assert.doesNotMatch(html, /data-act="delete-reimbursement"/);
  const january = renderApp({ ...state, month: '2027-01' });
  assert.match(january, /300\.000,00/);
  const dashboard = renderApp({ ...state, tab: 'dashboard', month: '2027-01' });
  assert.match(dashboard, /800\.000,00/);
  assert.match(january, /data-act="delete-reimbursement"/);
});

test('transaction and reimbursement forms expose the relevant controls', () => {
  const form = renderApp({ ...state, modal: { type: 'transaction', row: expense } });
  assert.match(form, /name="payment_source"/);
  assert.match(form, /data-advance-simulation/);
  const reimbursement = renderApp({ ...state, reimbursements: [payments[0]], modal: { type: 'reimbursement', row: expense } });
  assert.match(reimbursement, /name="payment_amount"/);
  assert.match(reimbursement, /300\.000,00/);
  assert.match(reimbursement, /min="2026-12-01"/);
});

test('CSV and Excel distinguish category cost from company cash payments', async () => {
  const { downloadCashflowCsv } = await import('../src/csv-exports.js');
  const { downloadCashflowExcel } = await import('../src/exports.js');
  const { default: ExcelJS } = await import('exceljs');
  let downloaded;
  const oldCreate = URL.createObjectURL;
  const oldRevoke = URL.revokeObjectURL;
  const oldDocument = globalThis.document;
  const oldWindow = globalThis.window;
  URL.createObjectURL = (blob) => { downloaded = blob; return 'blob:test'; };
  URL.revokeObjectURL = () => {};
  globalThis.document = { createElement: () => ({ click() {} }) };
  globalThis.window = { setTimeout() {} };
  try {
    const rows = [expense, { ...expense, is_advance: false, is_reimbursement: true, amount: 200000 }];
    downloadCashflowCsv(rows, { name: 'Kas' }, '2026-12');
    const csv = await downloaded.text();
    assert.match(csv, /"Dana talangan","500000"/);
    assert.match(csv, /"Reimbursement",""/);
    await downloadCashflowExcel(rows, { name: 'Kas' }, '2026-12', 'Desember 2026');
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await downloaded.arrayBuffer());
    const sheet = book.getWorksheet('Cashflow');
    assert.equal(sheet.getCell('I8').value, null);
    assert.equal(sheet.getCell('M8').value, 500000);
    assert.equal(sheet.getCell('I9').value, 200000);
    assert.equal(sheet.getCell('M9').value, null);
  } finally {
    URL.createObjectURL = oldCreate;
    URL.revokeObjectURL = oldRevoke;
    globalThis.document = oldDocument;
    globalThis.window = oldWindow;
  }
});

test('batch selection and confirmation show only unpaid balances and totals', () => {
  const other = { ...expense, id: 't2', category: 'Operasional', amount: 300000 };
  const partial = [payments[0]];
  const selectedState = { ...state, transactions: [expense, other], reimbursements: partial, selectedAdvances: ['t1', 't2'] };
  const html = renderApp(selectedState);
  assert.equal((html.match(/data-advance-select="/g) || []).length, 2);
  assert.match(html, /2 dipilih - Rp\s*600\.000,00/);
  assert.match(html, /data-advance-select-all checked/);
  assert.match(html, /data-act="reimburse-selected"/);
  const rows = [{ ...expense, balance: 300000 }, { ...other, balance: 300000 }];
  const confirmation = renderApp({ ...selectedState, modal: { type: 'batch-reimbursement', rows } });
  assert.match(confirmation, /Konfirmasi pelunasan 2 transaksi/);
  assert.match(confirmation, /600\.000,00/);
  assert.match(confirmation, /name="payment_date"/);
  assert.match(confirmation, /data-kind="batch-reimbursement"/);
  const settled = renderApp({ ...selectedState, reimbursements: payments, selectedAdvances: [] });
  assert.equal((settled.match(/data-advance-select="/g) || []).length, 1);
});

test('advance history can be hidden and shown without losing selected reimbursements', () => {
  const selected = { ...state, reimbursements: [payments[0]], selectedAdvances: ['t1'] };
  const hidden = renderApp({ ...selected, advanceHistoryOpen: false });
  assert.match(hidden, /data-act="toggle-advance-history" aria-expanded="false" aria-controls="advance-history">Tampilkan riwayat/);
  assert.match(hidden, /id="advance-history"\s+hidden/);
  const open = renderApp({ ...selected, advanceHistoryOpen: true });
  assert.match(open, /aria-expanded="true" aria-controls="advance-history">Sembunyikan riwayat/);
  assert.match(open, /id="advance-history"\s*>/);
  assert.match(open, /data-advance-select="t1" checked/);
  assert.match(open, /1 dipilih - Rp\s*300\.000,00/);
});
