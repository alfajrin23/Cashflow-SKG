import test from 'node:test';
import assert from 'node:assert/strict';
import { money } from '../src/helpers.js';
import { renderApp } from '../src/views.js';

const state = {
  configured: true, session: { user: { email: 'staff@example.com' } }, profile: { workspace_id: 'w', role: 'staff' },
  tab: 'tagihan', month: '2026-12', today: '2026-12-07', search: '', invoicePeriod: '',
  invoiceStatus: '', invoicePaymentStatus: '', invoiceRecapExpanded: true,
  contracts: [
    { id: 'cempaka', customer: 'Proyek Cempaka', contract_amount: '1000' },
    { id: 'melati', customer: 'Proyek Melati', contract_amount: '800' },
    { id: 'kenanga', customer: 'Proyek Kenanga', contract_amount: '550' },
  ],
  invoices: [
    { id: '1', contract_id: 'cempaka', customer: 'Proyek Cempaka', invoice_number: 'CEM-01', po_number: 'PO-CEM-01', invoice_date: '2026-11-30', amount: '300', paid_amount: '100' },
    { id: '2', contract_id: 'cempaka', customer: 'Nama pelanggan lama', invoice_number: 'CEM-02', invoice_date: '2026-10-23', amount: '200', paid_amount: '200' },
    { id: '3', contract_id: 'melati', customer: 'Proyek Melati', invoice_number: 'MEL-01', invoice_date: '2026-11-20', amount: '800', paid_amount: '800' },
    { id: '4', contract_id: null, customer: 'Teratai', invoice_number: 'TER-01', invoice_date: '2026-11-05', amount: '90', paid_amount: '10' },
  ],
};

function assertRecap(filters, amounts, contractCounts, invoiceCount) {
  const markup = renderApp({ ...state, ...filters });
  const kpis = markup.match(/<section class="invoice-kpis">(.*?)<\/section>/)[1];
  const values = [...kpis.matchAll(/<strong>(.*?)<\/strong>/g)].map(([, value]) => value);
  assert.deepEqual(values, [...amounts.map(money), contractCounts]);
  assert.ok(markup.includes(` · ${invoiceCount} invoice</p>`));
  assert.ok(markup.includes(`<div class="invoice-payment-history-actions"><strong>${money(amounts[1])}</strong>`));
}

test('invoice recap follows project, PO and invoice searches and restores general totals when cleared', () => {
  assertRecap({ search: '  CeMpAkA  ' }, [1000, 500, 200, 700], '1 / 0', 2);
  assertRecap({ search: 'po-cem-01' }, [1000, 300, 200, 700], '1 / 0', 1);
  assertRecap({ search: 'cem-02' }, [1000, 200, 0, 700], '1 / 0', 1);
  assertRecap({ search: '' }, [2350, 1390, 280, 1250], '2 / 1', 4);
});

test('invoice recap handles legacy customers, contracts without invoices and unmatched searches', () => {
  assertRecap({ search: 'teratai' }, [0, 90, 80, 0], '0 / 0', 1);
  assertRecap({ search: 'kenanga' }, [550, 0, 0, 550], '1 / 0', 0);
  assertRecap({ search: 'tidak ditemukan' }, [0, 0, 0, 0], '0 / 0', 0);
});

test('invoice recap combines search with the invoice period and payment status', () => {
  const filters = { invoicePeriod: '2026-11', invoicePaymentStatus: 'paid' };
  assertRecap({ ...filters, search: 'cempaka' }, [1000, 0, 0, 700], '1 / 0', 0);
  assertRecap({ ...filters, search: ' ' }, [2350, 800, 280, 1250], '2 / 1', 1);
});
