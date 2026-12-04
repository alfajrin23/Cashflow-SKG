import { advancePaid } from './advances.js';
import {
  deleteCashbook, deleteInvoice, deleteTransaction, deleteReimbursement, isConfigured, loadCashbooks, loadCustomerContracts, loadInputLogs, loadInvoices, loadProfile,
  loadTransactions, loadReimbursements, loadWorkspaceUsers, saveReimbursement, reimburseAdvances, saveCashbook, saveCustomerContract, saveInvoice, saveTransaction,
  setReceiptSentToOffice, setWorkspaceId, setWorkspaceUserRole, supabase,
} from './db.js';
import { esc, money, formatAmountInput, parseAmountInput, parseOpeningBalanceInput, statusForInvoice, today } from './helpers.js';
import { downloadCashflowCsv, downloadInvoiceCsv } from './csv-exports.js';
import { renderApp } from './views.js';
import './style.css';

const now = today();
const state = {
  configured: isConfigured, session: null, profile: null, profileLoading: false,
  profileError: '', authMode: 'login', authMessage: '', authMessageType: 'info',
  month: now.slice(0, 7), today: now, tab: 'dashboard', transactions: [], reimbursements: [], cashbooks: [], invoices: [], contracts: [],
  selectedCashbookId: '', selectedAdvances: [], advanceHistoryOpen: false, inputLogs: [], profiles: [], category: '', kind: '', search: '', invoiceStatus: '', invoicePaymentStatus: '',
  expandedInvoiceCustomer: null, invoicePeriod: '', invoiceRecapExpanded: false,
  incomeWeek: '', incomePlanPeriod: 'week',
  loading: false, busy: false, error: '', modal: null, toast: null,
};
const app = document.querySelector('#app');
let authGeneration = 0;

function render() {
  app.innerHTML = renderApp(state);
  updateAdvanceSimulation();
}

function notify(message, type = 'success') {
  const form = app.querySelector('[data-form="modal"]');
  const values = form ? [...new FormData(form).entries()] : null;
  state.toast = { message, type };
  render();
  const restored = app.querySelector('[data-form="modal"]');
  if (restored && values) {
    for (const [name, value] of values) if (restored.elements[name]) restored.elements[name].value = value;
    updateAdvanceSimulation();
  }
  window.clearTimeout(notify.timer);
  notify.timer = window.setTimeout(() => {
    state.toast = null;
    app.querySelector('.toast-stack')?.replaceChildren();
  }, 3500);
}

function message(error) {
  const text = String(error?.message || error || 'Terjadi kesalahan.');
  if (/reimburse_cashflow_advances/i.test(text)) return 'Fitur belum siap. Jalankan migrasi batch reimbursement di Supabase SQL Editor, lalu coba lagi.';
  if (/row-level security|permission denied|42501/i.test(text)) return 'Akses ditolak. Pastikan akun sudah terhubung ke workspace Cashflow SKG.';
  if (/failed to fetch|network/i.test(text)) return 'Tidak dapat terhubung ke Supabase. Periksa koneksi dan konfigurasi .env.local.';
  return text;
}

async function loadData({ withLogs = false, withUsers = false, withInvoices = false } = {}) {
  if (!state.profile?.workspace_id) return;
  const userId = state.session?.user?.id;
  state.loading = true;
  state.error = '';
  render();
  try {
    const [cashbooks, transactions, reimbursements, logs, profiles, invoices, contracts] = await Promise.all([
      loadCashbooks(),
      loadTransactions(),
      loadReimbursements(),
      withLogs && state.profile.role === 'developer' ? loadInputLogs(state.month) : Promise.resolve(null),
      withUsers && state.profile.role === 'developer' ? loadWorkspaceUsers() : Promise.resolve(null),
      withInvoices ? loadInvoices() : Promise.resolve(null),
      withInvoices ? loadCustomerContracts() : Promise.resolve(null),
    ]);
    if (state.session?.user?.id !== userId) return;
    state.cashbooks = cashbooks;
    if (!cashbooks.some((book) => book.id === state.selectedCashbookId)) {
      state.selectedCashbookId = cashbooks[0]?.id || '';
    }
    state.transactions = transactions;
    state.reimbursements = reimbursements;
    state.selectedAdvances = [];
    if (logs) state.inputLogs = logs;
    if (profiles) state.profiles = profiles;
    if (invoices) state.invoices = invoices;
    if (contracts) state.contracts = contracts;
  } catch (error) {
    if (state.session?.user?.id === userId) state.error = message(error);
  } finally {
    if (state.session?.user?.id === userId) {
      state.loading = false;
      render();
    }
  }
}

async function activateSession(session) {
  const request = ++authGeneration;
  state.session = session;
  state.profile = null;
  state.modal = null;
  state.error = '';
  state.inputLogs = [];
  state.profiles = [];
  state.transactions = [];
  state.reimbursements = [];
  state.selectedAdvances = [];
  state.cashbooks = [];
  state.selectedCashbookId = '';
  state.invoices = [];
  state.contracts = [];
  setWorkspaceId(null);
  if (!session) {
    state.profileLoading = false;
    render();
    return;
  }
  state.profileLoading = true;
  render();
  try {
    const profile = await loadProfile(session.user.id);
    if (request !== authGeneration) return;
    state.profile = profile;
    state.profileLoading = false;
    setWorkspaceId(profile.workspace_id);
    if (profile.workspace_id) await loadData({
      withLogs: state.tab === 'logs-input',
      withUsers: state.tab === 'accounts',
      withInvoices: state.tab === 'tagihan',
    });
    else render();
  } catch (error) {
    if (request !== authGeneration) return;
    state.profileLoading = false;
    state.profileError = message(error);
    render();
  }
}

function openTransaction(row = {}) {
  state.modal = { type: 'transaction', row };
  render();
}

function openInvoice(row = {}) {
  state.modal = { type: 'invoice', row };
  render();
}

function normalizedCustomer(value) {
  return String(value || '').trim().toLocaleLowerCase('id-ID');
}

function contractInvoices(contract) {
  const key = normalizedCustomer(contract.customer);
  return state.invoices.filter((row) => row.contract_id === contract.id
    || (!row.contract_id && normalizedCustomer(row.customer) === key));
}

function contractForInvoice(invoice) {
  const customer = normalizedCustomer(invoice.customer);
  return state.contracts.find((contract) => contract.id === invoice.contract_id
    || (!invoice.contract_id && normalizedCustomer(contract.customer) === customer));
}

function contractPaidAmount(contract) {
  return contractInvoices(contract).reduce((total, row) => total + Number(row.paid_amount || 0), 0);
}

function contractRemaining(contract) {
  return Math.max(Number(contract.contract_amount || 0) - contractPaidAmount(contract), 0);
}

function cashflowExportRows() {
  const term = state.search.trim().toLocaleLowerCase('id-ID');
  const matches = (row) => row.account_id === state.selectedCashbookId
    && (!state.category || row.category === state.category)
    && (!state.kind || row.kind === state.kind)
    && (!term || `${row.category || ''} ${row.requester || ''} ${row.description || ''}`.toLocaleLowerCase('id-ID').includes(term));
  const originals = state.transactions.filter((row) => row.transaction_date?.slice(0, 7) === state.month && matches(row));
  const payments = state.reimbursements.filter((p) => p.payment_date?.slice(0, 7) === state.month).flatMap((payment) => {
    const row = state.transactions.find((item) => item.id === payment.transaction_id);
    return row && matches(row) ? [{ ...row, transaction_date: payment.payment_date, amount: payment.amount,
      created_at: payment.created_at, is_advance: false, is_reimbursement: true }] : [];
  });
  return [...originals, ...payments].sort((a, b) => (a.transaction_date || '').localeCompare(b.transaction_date || '')
    || (a.created_at || '').localeCompare(b.created_at || ''));
}

function invoiceExportRows() {
  const term = state.search.trim().toLocaleLowerCase('id-ID');
  return state.invoices.filter((row) => {
    if (state.invoicePeriod && row.invoice_date?.slice(0, 7) !== state.invoicePeriod) return false;
    const contract = contractForInvoice(row);
    const remaining = contract ? contractRemaining(contract) : 0;
    const invoiceBalance = Math.max(Number(row.amount || 0) - Number(row.paid_amount || 0), 0);
    const matchesStatus = !state.invoiceStatus
      || (state.invoiceStatus === 'open' && contract && remaining > 0)
      || (state.invoiceStatus === 'partial' && contract && contractPaidAmount(contract) > 0 && remaining > 0)
      || (state.invoiceStatus === 'paid' && contract && remaining === 0)
      || (state.invoiceStatus === 'late' && invoiceBalance > 0 && row.due_date && row.due_date < state.today);
    const matchesInvoicePaymentStatus = !state.invoicePaymentStatus
      || (state.invoicePaymentStatus === 'paid' && invoiceBalance === 0)
      || (state.invoicePaymentStatus === 'unpaid' && invoiceBalance > 0);
    return matchesStatus
      && matchesInvoicePaymentStatus
      && (!term || `${row.customer || ''} ${row.invoice_number || ''} ${row.po_number || ''}`.toLocaleLowerCase('id-ID').includes(term));
  }).map((row) => ({ ...row, statusLabel: statusForInvoice(row)[1] }))
    .sort((a, b) => (a.customer || '').localeCompare(b.customer || '', 'id-ID', { sensitivity: 'base' })
      || (a.invoice_date || '').localeCompare(b.invoice_date || '')
      || (a.invoice_number || '').localeCompare(b.invoice_number || '', 'id-ID'));
}

function invoiceDetailsWithContractRows(invoiceRows) {
  return invoiceRows.map((row) => {
    const contract = contractForInvoice(row);
    return {
      ...row,
      contractGroupKey: contract?.id || `legacy:${normalizedCustomer(row.customer)}`,
      contractAmount: contract ? Number(contract.contract_amount || 0) : null,
      contractPaidAmount: contract ? contractPaidAmount(contract) : null,
      contractRemaining: contract ? contractRemaining(contract) : null,
    };
  }).sort((a, b) => normalizedCustomer(a.customer).localeCompare(normalizedCustomer(b.customer), 'id-ID')
    || (a.contractGroupKey || '').localeCompare(b.contractGroupKey || '', 'id-ID')
    || (a.invoice_date || '').localeCompare(b.invoice_date || '')
    || (a.invoice_number || '').localeCompare(b.invoice_number || '', 'id-ID'));
}

function exportCsv() {
  const cashbook = state.cashbooks.find((book) => book.id === state.selectedCashbookId);
  downloadCashflowCsv(cashflowExportRows(), cashbook, state.month);
}

function exportInvoicesCsv() {
  downloadInvoiceCsv(invoiceExportRows(), today(), state.invoicePeriod);
}

async function exportCashflowExcel() {
  try {
    const cashbook = state.cashbooks.find((book) => book.id === state.selectedCashbookId);
    const { downloadCashflowExcel } = await import('./exports.js');
    await downloadCashflowExcel(cashflowExportRows(), cashbook, state.month, new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric' }).format(new Date(`${state.month}-15T12:00:00`)));
    notify('File Excel cashflow berhasil dibuat.');
  } catch (error) {
    console.error('Gagal membuat file Excel cashflow:', error);
    notify('File Excel cashflow gagal dibuat. Coba lagi.', 'error');
  }
}

async function exportInvoicesExcel() {
  try {
    const { downloadInvoiceExcel } = await import('./exports.js');
    const invoiceRows = invoiceDetailsWithContractRows(invoiceExportRows());
    const periodLabel = state.invoicePeriod
      ? new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric' }).format(new Date(`${state.invoicePeriod}-15T12:00:00`))
      : 'Semua periode';
    const paymentStatusLabel = state.invoicePaymentStatus === 'paid' ? 'Sudah dibayar'
      : state.invoicePaymentStatus === 'unpaid' ? 'Belum lunas' : 'Semua status';
    const contractStatusLabel = state.invoiceStatus === 'open' ? 'Masih berjalan'
      : state.invoiceStatus === 'partial' ? 'Sudah ada pembayaran'
        : state.invoiceStatus === 'paid' ? 'Lunas'
          : state.invoiceStatus === 'late' ? 'Ada invoice jatuh tempo' : 'Semua kontrak';
    await downloadInvoiceExcel(invoiceRows, today(), periodLabel, paymentStatusLabel, contractStatusLabel);
    notify('File Excel invoice berhasil dibuat.');
  } catch (error) {
    console.error('Gagal membuat file Excel invoice:', error);
    notify('File Excel invoice gagal dibuat. Coba lagi.', 'error');
  }
}

async function handleClick(event) {
  const button = event.target.closest('[data-act]');
  if (!button) return;
  const { act, tab } = button.dataset;
  if (act === 'toggle-advance-history') {
    state.advanceHistoryOpen = !state.advanceHistoryOpen;
    render();
    app.querySelector('[data-act="toggle-advance-history"]')?.focus();
    return;
  }
  if (act === 'category-recap-filter') {
    const category = button.dataset.category || '';
    const kind = button.dataset.kind || '';
    const isSelected = state.category === category && state.kind === kind;
    state.category = isSelected ? '' : category;
    state.kind = isSelected ? '' : kind;
    render();
    document.querySelector('#cashflow-transactions')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (act === 'clear-category-recap') {
    state.category = '';
    state.kind = '';
    render();
    return;
  }
  if (act === 'navigate') {
    if (['logs-input', 'accounts'].includes(tab) && state.profile?.role !== 'developer') return;
    state.tab = tab;
    state.search = '';
    state.invoiceStatus = '';
    state.invoicePaymentStatus = '';
    if (tab === 'tagihan') {
      state.expandedInvoiceCustomer = null;
      state.invoiceRecapExpanded = Boolean(state.invoicePeriod);
    }
    await loadData({ withLogs: tab === 'logs-input', withUsers: tab === 'accounts', withInvoices: tab === 'tagihan' });
    return;
  }
  if (act === 'auth-mode') {
    state.authMode = button.dataset.mode;
    state.authMessage = '';
    render();
    return;
  }
  if (act === 'new-transaction') {
    if (!state.cashbooks.length) { notify('Tambahkan buku kas terlebih dahulu.', 'error'); return; }
    openTransaction();
    return;
  }
  if (act === 'new-cashbook') { state.modal = { type: 'cashbook', row: {} }; render(); return; }
  if (act === 'edit-cashbook') {
    const cashbook = state.cashbooks.find((book) => book.id === state.selectedCashbookId);
    if (cashbook) { state.modal = { type: 'cashbook-edit', row: cashbook }; render(); }
    return;
  }
  if (act === 'delete-cashbook') {
    const cashbook = state.cashbooks.find((book) => book.id === state.selectedCashbookId);
    if (!cashbook) return;
    const transactionCount = state.transactions.filter((row) => row.account_id === cashbook.id).length;
    if (transactionCount) {
      notify(`Buku kas masih memiliki ${transactionCount} transaksi. Hapus atau pindahkan transaksinya sebelum menghapus buku kas.`, 'error');
      return;
    }
    if (!window.confirm(`Hapus buku kas “${cashbook.name}”? Tindakan ini tidak dapat dibatalkan.`)) return;
    state.busy = true;
    render();
    try {
      await deleteCashbook(cashbook.id);
      state.cashbooks = state.cashbooks.filter((book) => book.id !== cashbook.id);
      state.selectedCashbookId = state.cashbooks[0]?.id || '';
      state.inputLogs = [];
      state.busy = false;
      render();
      notify('Buku kas berhasil dihapus.');
    } catch (error) {
      state.busy = false;
      render();
      notify(error?.code === '23503'
        ? 'Buku kas memiliki transaksi terkait. Hapus atau pindahkan transaksinya terlebih dahulu.'
        : message(error), 'error');
    }
    return;
  }
  if (act === 'new-customer-contract') {
    state.modal = { type: 'contract', row: { customer: button.dataset.customer || '' } };
    render();
    return;
  }
  if (act === 'new-contract') { state.modal = { type: 'contract', row: {} }; render(); return; }
  if (act === 'edit-contract') {
    const contract = state.contracts.find((item) => item.id === button.dataset.id);
    if (contract) { state.modal = { type: 'contract', row: contract }; render(); }
    return;
  }
  if (act === 'record-contract-payment') {
    const contract = state.contracts.find((item) => item.id === button.dataset.contractId);
    if (contract && contractRemaining(contract) > 0) {
      state.modal = { type: 'contract-payment', row: contract };
      render();
    }
    return;
  }
  if (act === 'edit-invoice') {
    const row = state.invoices.find((item) => item.id === button.dataset.id);
    if (row) openInvoice(row);
    return;
  }
  if (act === 'toggle-invoice-customer') {
    const key = button.dataset.customerKey;
    const isOpen = state.expandedInvoiceCustomer === key;
    state.expandedInvoiceCustomer = isOpen ? '' : key;
    render();
    return;
  }
  if (act === 'toggle-invoice-recap') {
    state.invoiceRecapExpanded = !state.invoiceRecapExpanded;
    render();
    return;
  }
  if (act === 'record-customer-payment') {
    const key = button.dataset.customerKey;
    const rows = state.invoices.filter((row) => String(row.customer || 'Customer belum dicatat').trim().toLocaleLowerCase('id-ID') === key
      && Math.max(Number(row.amount || 0) - Number(row.paid_amount || 0), 0) > 0)
      .sort((a, b) => (a.due_date || '').localeCompare(b.due_date || '') || (a.invoice_date || '').localeCompare(b.invoice_date || ''));
    if (!rows.length) return;
    state.expandedInvoiceCustomer = key;
    state.modal = rows.length === 1
      ? { type: 'invoice-payment', row: rows[0] }
      : { type: 'customer-payment', row: { customer: button.dataset.customer, customerKey: key } };
    render();
    return;
  }
  if (act === 'record-invoice-payment') {
    const row = state.invoices.find((item) => item.id === button.dataset.id);
    if (row) { state.modal = { type: 'invoice-payment', row }; render(); }
    return;
  }
  if (act === 'confirm-invoice-paid') {
    const row = state.invoices.find((item) => item.id === button.dataset.id);
    if (row && Number(row.paid_amount || 0) < Number(row.amount || 0)) {
      state.modal = { type: 'confirm-invoice-paid', row };
      render();
    }
    return;
  }
  if (act === 'delete-invoice') {
    const row = state.invoices.find((item) => item.id === button.dataset.id);
    if (!row || !window.confirm(`Hapus invoice ${row.invoice_number} milik ${row.customer}?`)) return;
    try {
      await deleteInvoice(row.id);
      state.invoices = state.invoices.filter((item) => item.id !== row.id);
      render();
      notify('Invoice dihapus.');
    } catch (error) { notify(message(error), 'error'); }
    return;
  }
  if (act === 'reimburse-selected') {
    const rows = state.transactions.filter((item) => state.selectedAdvances.includes(item.id)
      && item.account_id === state.selectedCashbookId && item.is_advance)
      .map((item) => ({ ...item, balance: Number(item.amount) - advancePaid(item, state.reimbursements) }))
      .filter((item) => item.balance > 0);
    if (!rows.length || rows.length !== state.selectedAdvances.length) {
      state.selectedAdvances = [];
      notify('Pilihan dana talangan sudah berubah. Pilih kembali transaksi yang ingin dilunasi.', 'error');
      return;
    }
    state.modal = { type: 'batch-reimbursement', rows };
    render();
    return;
  }
  if (act === 'reimburse') {
    const row = state.transactions.find((item) => item.id === button.dataset.id && item.is_advance);
    if (row) { state.modal = { type: 'reimbursement', row }; render(); }
    return;
  }
  if (act === 'delete-reimbursement') {
    const payment = state.reimbursements.find((item) => item.id === button.dataset.id);
    if (!payment || !window.confirm('Hapus catatan reimbursement ini? Sisa talangan dan saldo buku kas akan disesuaikan.')) return;
    try {
      await deleteReimbursement(payment.id);
      state.reimbursements = state.reimbursements.filter((item) => item.id !== payment.id);
      state.inputLogs = [];
      notify('Reimbursement dihapus.');
    } catch (error) { notify(message(error), 'error'); }
    return;
  }
  if (act === 'edit') {
    const row = state.transactions.find((item) => item.id === button.dataset.id);
    if (row) openTransaction(row);
    return;
  }
  if (act === 'delete') {
    const row = state.transactions.find((item) => item.id === button.dataset.id);
    if (row && state.reimbursements.some((payment) => payment.transaction_id === row.id)) { notify('Hapus semua reimbursement terkait sebelum menghapus transaksi.', 'error'); return; }
    if (!row || !window.confirm(`Hapus transaksi ${row.category} sebesar Rp ${Number(row.amount).toLocaleString('id-ID')}?`)) return;
    try {
      await deleteTransaction(row.id);
      state.transactions = state.transactions.filter((item) => item.id !== row.id);
      state.inputLogs = [];
      render();
      notify('Transaksi dihapus.');
    } catch (error) { notify(message(error), 'error'); }
    return;
  }
  if (act === 'toggle-receipt-sent') {
    const row = state.transactions.find((item) => item.id === button.dataset.id);
    if (!row) return;
    const sent = !row.receipt_sent_to_office;
    const confirmation = sent
      ? `Konfirmasi bukti transaksi ${row.category} sebesar Rp ${Number(row.amount).toLocaleString('id-ID')} sudah dikirim ke office?`
      : `Batalkan konfirmasi bukti transaksi ${row.category} sudah dikirim ke office?`;
    if (!window.confirm(confirmation)) return;
    state.busy = true;
    render();
    try {
      const updated = await setReceiptSentToOffice(row.id, sent);
      state.transactions = state.transactions.map((item) => item.id === updated.id ? updated : item);
      state.inputLogs = [];
      state.busy = false;
      render();
      notify(sent ? 'Bukti ditandai sudah dikirim ke office.' : 'Konfirmasi pengiriman bukti dibatalkan.');
    } catch (error) {
      state.busy = false;
      render();
      notify(message(error), 'error');
    }
    return;
  }
  if (act === 'edit-opening') {
    const cashbook = state.cashbooks.find((book) => book.id === state.selectedCashbookId);
    if (!cashbook) return;
    state.modal = { type: 'opening', row: cashbook };
    render();
    return;
  }
  if (act === 'close-modal' || (act === 'backdrop' && event.target === button)) {
    state.modal = null;
    render();
    return;
  }
  if (act === 'export') { exportCsv(); return; }
  if (act === 'export-excel') { await exportCashflowExcel(); return; }
  if (act === 'export-invoices') { exportInvoicesCsv(); return; }
  if (act === 'export-invoices-excel') { await exportInvoicesExcel(); return; }
  if (act === 'retry') {
    await loadData({ withLogs: state.tab === 'logs-input', withUsers: state.tab === 'accounts', withInvoices: state.tab === 'tagihan' });
    return;
  }
  if (act === 'signout') {
    if (supabase) await supabase.auth.signOut();
  }
}

function updateAdvanceSimulation() {
  const form = app.querySelector('[data-kind="transaction"]');
  const preview = form?.querySelector('[data-advance-simulation]');
  if (!preview) return;
  const category = form.elements.category.value.trim() || 'kategori';
  const amount = parseAmountInput(form.elements.amount.value);
  const advance = form.elements.payment_source.value === 'advance' && form.elements.kind.value === 'debit';
  const row = state.transactions.find((item) => item.id === form.dataset.id);
  const paid = row ? advancePaid(row, state.reimbursements) : 0;
  preview.innerHTML = form.elements.payment_source.value === 'advance' && form.elements.kind.value !== 'debit'
    ? '<strong>Simulasi pencatatan</strong><p>Dana talangan hanya tersedia untuk uang keluar.</p>'
    : advance
    ? `<strong>Simulasi pencatatan</strong><p>Biaya ${esc(category)}: ${money(amount)} - Dana talangan belum diganti: ${money(Math.max(amount - paid, 0))} - Saldo perusahaan saat transaksi: tidak berkurang.</p><p>Contoh: jika reimbursement ${money(Math.floor(Math.max(amount - paid, 0) / 2))}, sisa talangan menjadi ${money(Math.ceil(Math.max(amount - paid, 0) / 2))}. Biaya ${esc(category)} tetap ${money(amount)}.</p>`
    : '<strong>Simulasi pencatatan</strong><p>Transaksi memakai uang perusahaan. Dana talangan tidak bertambah.</p>';
}

function handleInput(event) {
  const target = event.target;
  if (target.matches('[data-money-input]')) {
    const decimal = target.dataset.moneyInput === 'decimal';
    const [whole, ...fraction] = decimal ? target.value.split(',') : [target.value];
    if (decimal && (!/^-?[0-9.]*$/.test(whole) || ['insertFromPaste', 'insertFromDrop'].includes(event.inputType))) return;
    const amountCharacters = decimal ? /[^.]/g : /[0-9]/g;
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? start;
    const charactersBeforeStart = target.value.slice(0, start).match(amountCharacters)?.length ?? 0;
    const charactersBeforeEnd = target.value.slice(0, end).match(amountCharacters)?.length ?? 0;
    const sign = decimal && whole.startsWith('-') ? '-' : '';
    target.value = [sign + formatAmountInput(whole), ...fraction].join(',');
    const caretForCharacters = (count) => {
      if (count === 0) return 0;
      let seen = 0;
      for (let index = 0; index < target.value.length; index += 1) {
        if (target.value[index].match(amountCharacters)) seen += 1;
        if (seen === count) return index + 1;
      }
      return target.value.length;
    };
    target.setSelectionRange(caretForCharacters(charactersBeforeStart), caretForCharacters(charactersBeforeEnd));
    updateAdvanceSimulation();
    return;
  }
  if (target.form?.dataset.kind === 'transaction') updateAdvanceSimulation();
  if (target.matches('[data-filter="search"]')) {
    state.search = target.value;
    if (state.tab === 'tagihan') state.invoiceRecapExpanded = true;
    const start = target.selectionStart;
    render();
    const input = app.querySelector('[data-filter="search"]');
    input?.focus();
    input?.setSelectionRange(start, start);
  }
}

async function handleChange(event) {
  const target = event.target;
  if (target.form?.dataset.kind === 'transaction') updateAdvanceSimulation();
  if (target.matches('[data-advance-select]')) {
    const id = target.dataset.advanceSelect;
    state.selectedAdvances = target.checked ? [...new Set([...state.selectedAdvances, id])] : state.selectedAdvances.filter((item) => item !== id);
    render();
    return;
  }
  if (target.matches('[data-advance-select-all]')) {
    state.selectedAdvances = target.checked ? [...app.querySelectorAll('[data-advance-select]')].map((item) => item.dataset.advanceSelect) : [];
    render();
    return;
  }
  if (target.matches('[data-filter="cashbook"]')) {
    state.selectedCashbookId = target.value;
    state.selectedAdvances = [];
    state.category = '';
    state.kind = '';
    state.search = '';
    render();
    return;
  }
  if (target.matches('[data-customer-payment-invoice]')) {
    const invoice = state.invoices.find((row) => row.id === target.value);
    const amountInput = target.form?.querySelector('[name="payment_amount"]');
    if (invoice && amountInput) amountInput.value = formatAmountInput(Math.max(Number(invoice.amount || 0) - Number(invoice.paid_amount || 0), 0));
    return;
  }
  if (target.matches('[data-filter="month"]')) {
    if (!target.value) return;
    state.month = target.value;
    state.selectedAdvances = [];
    if (state.tab === 'logs-input' && state.profile?.role === 'developer') {
      try { state.inputLogs = await loadInputLogs(state.month); }
      catch (error) { state.error = message(error); }
    }
    render();
    return;
  }
  if (target.matches('[data-filter="invoicePeriod"]')) {
    state.invoicePeriod = target.value;
    state.expandedInvoiceCustomer = null;
    state.invoiceRecapExpanded = true;
    render();
    return;
  }
  if (target.matches('[data-filter="category"]')) { state.category = target.value; render(); return; }
  if (target.matches('[data-filter="invoiceStatus"]')) { state.invoiceStatus = target.value; state.invoiceRecapExpanded = true; render(); return; }
  if (target.matches('[data-filter="invoicePaymentStatus"]')) { state.invoicePaymentStatus = target.value; state.invoiceRecapExpanded = true; render(); return; }
  if (target.matches('[data-filter="incomeWeek"]')) {
    if (target.value === 'month') state.incomePlanPeriod = 'month';
    else { state.incomePlanPeriod = 'week'; state.incomeWeek = target.value; }
    render();
    return;
  }
  if (target.matches('[data-filter="kind"]')) { state.kind = target.value; render(); }
}

async function handleSubmit(event) {
  const form = event.target.closest('[data-form]');
  if (!form) return;
  event.preventDefault();
  if (form.dataset.form === 'auth') {
    const values = Object.fromEntries(new FormData(form).entries());
    state.busy = true;
    state.authMessage = '';
    render();
    try {
      if (form.dataset.mode === 'signup') {
        const { data, error } = await supabase.auth.signUp({ email: values.email, password: values.password });
        if (error) throw error;
        if (!data.session) {
          state.authMessage = 'Akun staff dibuat. Setelah konfirmasi email, developer perlu menghubungkan akun ini ke workspace.';
          state.authMessageType = 'info';
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email: values.email, password: values.password });
        if (error) throw error;
      }
    } catch (error) {
      state.authMessage = message(error);
      state.authMessageType = 'warn';
    } finally {
      state.busy = false;
      render();
    }
    return;
  }
  if (form.dataset.form === 'account-role') {
    if (state.profile?.role !== 'developer') return;
    const values = Object.fromEntries(new FormData(form).entries());
    state.busy = true;
    render();
    try {
      await setWorkspaceUserRole(values.user_id, values.role);
      const [profiles, logs] = await Promise.all([
        loadWorkspaceUsers(),
        loadInputLogs(state.month),
      ]);
      state.profiles = profiles;
      state.inputLogs = logs;
      state.error = '';
      notify('Akses akun berhasil diperbarui.');
    } catch (error) {
      notify(message(error), 'error');
    } finally {
      state.busy = false;
      render();
    }
    return;
  }
  if (form.dataset.form !== 'modal') return;
  const values = Object.fromEntries(new FormData(form).entries());
  const openingBalance = parseOpeningBalanceInput(values.opening_balance);
  if (form.elements.opening_balance && openingBalance === null) {
    notify('Gunakan format saldo awal seperti 1.004.727,12.', 'error');
    return;
  }
  if (form.dataset.kind === 'transaction' && parseAmountInput(values.amount) < 1) {
    notify('Nominal transaksi harus lebih dari 0.', 'error');
    return;
  }
  if (form.dataset.kind === 'transaction' && !String(values.category || '').trim()) {
    notify('Kategori transaksi wajib diisi.', 'error');
    return;
  }
  if (form.dataset.kind === 'transaction' && !state.cashbooks.some((book) => book.id === values.account_id)) {
    notify('Pilih buku kas yang valid.', 'error');
    return;
  }
  if (form.dataset.kind === 'transaction' && values.payment_source === 'advance' && values.kind !== 'debit') {
    notify('Dana talangan hanya dapat digunakan untuk uang keluar.', 'error'); return;
  }
  if (form.dataset.kind === 'batch-reimbursement') {
    const rows = state.modal?.type === 'batch-reimbursement' ? state.modal.rows : [];
    if (!rows.length || !values.payment_date || rows.some((item) => values.payment_date < item.transaction_date)) {
      notify('Pilih tanggal reimbursement yang tidak lebih awal dari tanggal setiap transaksi.', 'error'); return;
    }
  }
  if (form.dataset.kind === 'reimbursement') {
    const row = state.transactions.find((item) => item.id === form.dataset.id && item.is_advance);
    const remaining = row ? Number(row.amount) - advancePaid(row, state.reimbursements) : 0;
    const payment = parseAmountInput(values.payment_amount);
    if (!row || payment < 1 || payment > remaining || !values.payment_date || values.payment_date < row.transaction_date) {
      notify('Periksa tanggal dan nominal reimbursement: nominal harus lebih dari 0 dan tidak melebihi sisa talangan.', 'error'); return;
    }
  }
  if (['cashbook', 'cashbook-edit'].includes(form.dataset.kind)) {
    const name = String(values.name || '').trim();
    if (!name) { notify('Nama buku kas wajib diisi.', 'error'); return; }
    if (name.length > 80) { notify('Nama buku kas maksimal 80 karakter.', 'error'); return; }
    if (state.cashbooks.some((book) => book.id !== form.dataset.id
      && book.name.toLocaleLowerCase('id-ID') === name.toLocaleLowerCase('id-ID'))) {
      notify('Nama buku kas tersebut sudah digunakan.', 'error');
      return;
    }
  }
  if (form.dataset.kind === 'cashbook-edit' && !state.cashbooks.some((book) => book.id === form.dataset.id)) {
    notify('Buku kas tidak ditemukan. Muat ulang halaman lalu coba lagi.', 'error');
    return;
  }
  if (form.dataset.kind === 'opening' && !state.cashbooks.some((book) => book.id === form.dataset.id)) {
    notify('Buku kas tidak ditemukan. Muat ulang halaman lalu coba lagi.', 'error');
    return;
  }
  if (form.dataset.kind === 'invoice') {
    const amount = parseAmountInput(values.amount);
    const paidAmount = parseAmountInput(values.paid_amount);
    if (amount < 1) { notify('Nilai invoice harus lebih dari 0.', 'error'); return; }
    if (paidAmount > amount) { notify('Pembayaran tidak boleh melebihi nilai invoice.', 'error'); return; }
    if (paidAmount > 0 && !values.paid_date) { notify('Tanggal pembayaran wajib diisi jika ada pembayaran.', 'error'); return; }
    const previous = state.invoices.find((invoice) => invoice.id === form.dataset.id);
    const contract = previous ? contractForInvoice(previous) : null;
    if (contract && contractPaidAmount(contract) - Number(previous.paid_amount || 0) + paidAmount > Number(contract.contract_amount || 0)) {
      notify('Jumlah pembayaran akan melebihi nilai kontrak.', 'error');
      return;
    }
  }
  if (form.dataset.kind === 'contract') {
    const customer = values.customer.trim();
    const amount = parseAmountInput(values.contract_amount);
    const existing = state.contracts.find((contract) => contract.id === form.dataset.id);
    if (!customer) { notify('Nama customer wajib diisi.', 'error'); return; }
    if (amount < 1) { notify('Nilai kontrak harus lebih dari 0.', 'error'); return; }
    if (form.dataset.id && !existing) { notify('Kontrak tidak ditemukan. Muat ulang halaman lalu coba lagi.', 'error'); return; }
    if (existing && amount < contractPaidAmount(existing)) {
      notify(`Nilai kontrak tidak boleh kurang dari jumlah terbayar Rp ${contractPaidAmount(existing).toLocaleString('id-ID')}.`, 'error');
      return;
    }
    if (!existing && state.contracts.some((contract) => normalizedCustomer(contract.customer) === normalizedCustomer(customer))) {
      notify('Kontrak untuk customer ini sudah ada.', 'error');
      return;
    }
  }
  if (form.dataset.kind === 'contract-payment') {
    const contract = state.contracts.find((item) => item.id === form.dataset.contractId);
    const amount = parseAmountInput(values.amount);
    const remaining = contract ? contractRemaining(contract) : 0;
    if (!contract) { notify('Kontrak tidak ditemukan. Muat ulang halaman lalu coba lagi.', 'error'); return; }
    if (!values.invoice_number.trim()) { notify('Nomor invoice wajib diisi.', 'error'); return; }
    if (amount < 1) { notify('Nominal pembayaran harus lebih dari 0.', 'error'); return; }
    if (!['paid', 'unpaid'].includes(values.payment_status)) { notify('Pilih status pembayaran.', 'error'); return; }
    if (amount > remaining) { notify(`Nominal melebihi sisa kontrak Rp ${remaining.toLocaleString('id-ID')}.`, 'error'); return; }
    if (state.invoices.some((invoice) => normalizedCustomer(invoice.invoice_number) === normalizedCustomer(values.invoice_number))) {
      notify('Nomor invoice tersebut sudah digunakan.', 'error');
      return;
    }
  }
  if (form.dataset.kind === 'invoice-payment') {
    const invoice = state.invoices.find((row) => row.id === form.dataset.id);
    const balance = Math.max(Number(invoice?.amount || 0) - Number(invoice?.paid_amount || 0), 0);
    const payment = parseAmountInput(values.payment_amount);
    if (!invoice) { notify('Invoice tidak ditemukan. Muat ulang halaman lalu coba lagi.', 'error'); return; }
    if (payment < 1) { notify('Nominal pembayaran harus lebih dari 0.', 'error'); return; }
    if (payment > balance) { notify(`Pembayaran melebihi sisa invoice Rp ${balance.toLocaleString('id-ID')}.`, 'error'); return; }
    const contract = contractForInvoice(invoice);
    if (contract && payment > contractRemaining(contract)) { notify('Pembayaran melebihi sisa kontrak.', 'error'); return; }
  }
  if (form.dataset.kind === 'customer-payment') {
    const invoice = state.invoices.find((row) => row.id === values.invoice_id);
    const balance = Math.max(Number(invoice?.amount || 0) - Number(invoice?.paid_amount || 0), 0);
    const payment = parseAmountInput(values.payment_amount);
    if (!invoice) { notify('Invoice tidak ditemukan. Muat ulang halaman lalu coba lagi.', 'error'); return; }
    if (payment < 1) { notify('Nominal pembayaran harus lebih dari 0.', 'error'); return; }
    if (payment > balance) { notify(`Pembayaran melebihi sisa invoice Rp ${balance.toLocaleString('id-ID')}.`, 'error'); return; }
    const contract = contractForInvoice(invoice);
    if (contract && payment > contractRemaining(contract)) { notify('Pembayaran melebihi sisa kontrak.', 'error'); return; }
  }
  if (form.dataset.kind === 'confirm-invoice-paid') {
    const invoice = state.invoices.find((row) => row.id === form.dataset.id);
    if (!invoice) { notify('Invoice tidak ditemukan. Muat ulang halaman lalu coba lagi.', 'error'); return; }
    const payment = Math.max(Number(invoice.amount || 0) - Number(invoice.paid_amount || 0), 0);
    const contract = contractForInvoice(invoice);
    if (payment < 1) { notify('Invoice ini sudah lunas.', 'error'); return; }
    if (contract && payment > contractRemaining(contract)) { notify('Pembayaran melebihi sisa kontrak.', 'error'); return; }
    if (!values.paid_date) { notify('Tanggal pembayaran wajib diisi.', 'error'); return; }
  }
  state.busy = true;
  render();
  try {
    if (form.dataset.kind === 'batch-reimbursement') {
      const selections = state.modal.rows.map((item) => ({ id: item.id, amount: item.balance }));
      const payments = await reimburseAdvances(selections, values.payment_date);
      state.reimbursements = [...payments, ...state.reimbursements];
      state.selectedAdvances = [];
      state.inputLogs = [];
    } else if (form.dataset.kind === 'reimbursement') {
      const payment = await saveReimbursement({ transaction_id: form.dataset.id, payment_date: values.payment_date, amount: parseAmountInput(values.payment_amount) });
      state.reimbursements = [payment, ...state.reimbursements];
      if (Number(state.modal.row.amount) - advancePaid(state.modal.row, state.reimbursements) <= 0) {
        state.selectedAdvances = state.selectedAdvances.filter((id) => id !== state.modal.row.id);
      }
      state.inputLogs = [];
    } else if (form.dataset.kind === 'opening') {
      const cashbook = await saveCashbook({
        opening_balance: openingBalance,
        opening_balance_date: values.opening_balance_date,
      }, form.dataset.id);
      state.cashbooks = state.cashbooks.map((book) => book.id === cashbook.id ? cashbook : book);
      state.inputLogs = [];
    } else if (form.dataset.kind === 'cashbook') {
      const cashbook = await saveCashbook({
        name: values.name.trim(),
        bank_name: values.bank_name.trim(),
        account_number: values.account_number.trim(),
        opening_balance: openingBalance,
        opening_balance_date: values.opening_balance_date,
      });
      state.cashbooks = [...state.cashbooks, cashbook];
      state.selectedCashbookId = cashbook.id;
      state.category = '';
      state.kind = '';
      state.search = '';
      state.inputLogs = [];
    } else if (form.dataset.kind === 'cashbook-edit') {
      const cashbook = await saveCashbook({
        name: values.name.trim(),
        bank_name: values.bank_name.trim(),
        account_number: values.account_number.trim(),
      }, form.dataset.id);
      state.cashbooks = state.cashbooks.map((book) => book.id === cashbook.id ? cashbook : book);
      state.inputLogs = [];
    } else if (form.dataset.kind === 'contract') {
      const contract = await saveCustomerContract(form.dataset.id
        ? { contract_amount: parseAmountInput(values.contract_amount) }
        : { customer: values.customer.trim(), contract_amount: parseAmountInput(values.contract_amount) }, form.dataset.id || null);
      state.contracts = (form.dataset.id
        ? state.contracts.map((item) => item.id === contract.id ? contract : item)
        : [...state.contracts, contract])
        .sort((a, b) => a.customer.localeCompare(b.customer, 'id-ID', { sensitivity: 'base' }));
      state.inputLogs = [];
    } else if (form.dataset.kind === 'contract-payment') {
      const contract = state.contracts.find((item) => item.id === form.dataset.contractId);
      const amount = parseAmountInput(values.amount);
      const isPaid = values.payment_status === 'paid';
      const invoice = await saveInvoice({
        contract_id: contract.id,
        invoice_date: values.invoice_date,
        due_date: null,
        paid_date: isPaid ? values.invoice_date : null,
        customer: contract.customer,
        invoice_number: values.invoice_number.trim(),
        po_number: values.po_number.trim(),
        amount,
        paid_amount: isPaid ? amount : 0,
      });
      state.invoices = [...state.invoices, invoice]
        .sort((a, b) => (a.customer || '').localeCompare(b.customer || '', 'id-ID', { sensitivity: 'base' })
          || (a.invoice_date || '').localeCompare(b.invoice_date || ''));
      state.inputLogs = [];
    } else if (form.dataset.kind === 'invoice') {
      const invoice = await saveInvoice({
        invoice_date: values.invoice_date,
        due_date: values.due_date || null,
        paid_date: values.paid_date || null,
        customer: values.customer.trim(),
        invoice_number: values.invoice_number.trim(),
        po_number: values.po_number.trim(),
        amount: parseAmountInput(values.amount),
        paid_amount: parseAmountInput(values.paid_amount),
      }, form.dataset.id || null);
      state.invoices = [invoice, ...state.invoices.filter((item) => item.id !== invoice.id)]
        .sort((a, b) => (a.customer || '').localeCompare(b.customer || '', 'id-ID', { sensitivity: 'base' })
          || (a.invoice_date || '').localeCompare(b.invoice_date || ''));
      state.inputLogs = [];
    } else if (['invoice-payment', 'customer-payment'].includes(form.dataset.kind)) {
      const invoiceId = form.dataset.kind === 'customer-payment' ? values.invoice_id : form.dataset.id;
      const previous = state.invoices.find((item) => item.id === invoiceId);
      const invoice = await saveInvoice({
        paid_amount: Number(previous.paid_amount || 0) + parseAmountInput(values.payment_amount),
        paid_date: values.paid_date,
      }, previous.id);
      state.invoices = state.invoices.map((item) => item.id === invoice.id ? invoice : item);
      state.inputLogs = [];
    } else if (form.dataset.kind === 'confirm-invoice-paid') {
      const previous = state.invoices.find((item) => item.id === form.dataset.id);
      const invoice = await saveInvoice({
        paid_amount: Number(previous.amount || 0),
        paid_date: values.paid_date,
      }, previous.id);
      state.invoices = state.invoices.map((item) => item.id === invoice.id ? invoice : item);
      state.inputLogs = [];
    } else {
      const row = await saveTransaction({
        account_id: values.account_id,
        transaction_date: values.transaction_date,
        kind: values.kind,
        category: values.category.trim(),
        requester: values.requester.trim(),
        description: values.description.trim(),
        amount: parseAmountInput(values.amount),
        is_advance: values.payment_source === 'advance',
      }, form.dataset.id || null);
      state.transactions = [row, ...state.transactions.filter((item) => item.id !== row.id)]
        .sort((a, b) => (b.transaction_date || '').localeCompare(a.transaction_date || ''));
      state.inputLogs = [];
    }
    state.modal = null;
    state.busy = false;
    render();
    notify(form.dataset.kind === 'batch-reimbursement' ? 'Reimbursement transaksi terpilih berhasil dikonfirmasi.' : form.dataset.kind === 'reimbursement' ? 'Reimbursement berhasil dicatat.' : form.dataset.kind === 'cashbook' ? 'Buku kas baru berhasil dibuat.'
      : form.dataset.kind === 'cashbook-edit' ? 'Detail buku kas berhasil diperbarui.'
      : form.dataset.kind === 'opening' ? 'Saldo awal buku kas diperbarui.'
      : form.dataset.kind === 'contract' ? (form.dataset.id ? 'Nilai kontrak berhasil diperbarui.' : 'Kontrak berhasil disimpan.')
      : form.dataset.kind === 'contract-payment' ? 'Pembayaran kontrak berhasil dicatat.'
        : form.dataset.kind === 'confirm-invoice-paid' ? 'Status invoice diperbarui menjadi lunas.'
        : ['invoice-payment', 'customer-payment'].includes(form.dataset.kind) ? 'Pembayaran invoice berhasil dicatat.'
      : form.dataset.kind === 'invoice' ? (form.dataset.id ? 'Perubahan invoice berhasil disimpan.' : 'Invoice berhasil disimpan.')
        : form.dataset.id ? 'Perubahan berhasil disimpan.' : 'Data berhasil disimpan.');
  } catch (error) {
    state.busy = false;
    render();
    notify(message(error), 'error');
    const restored = app.querySelector('[data-form="modal"]');
    if (restored) {
      for (const [name, value] of Object.entries(values)) if (restored.elements[name]) restored.elements[name].value = value;
      updateAdvanceSimulation();
    }
  }
}

app.addEventListener('click', handleClick);
app.addEventListener('input', handleInput);
app.addEventListener('change', handleChange);
app.addEventListener('submit', handleSubmit);

if (isConfigured) {
  supabase.auth.onAuthStateChange((_event, session) => { void activateSession(session); });
  supabase.auth.getSession().then(({ data, error }) => {
    if (error) {
      state.authMessage = message(error);
      state.authMessageType = 'warn';
      render();
    } else if (!state.session) void activateSession(data.session);
  }).catch((error) => {
    state.authMessage = message(error);
    state.authMessageType = 'warn';
    render();
  });
}

render();
