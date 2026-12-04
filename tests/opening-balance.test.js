import test from 'node:test';
import assert from 'node:assert/strict';
import { formatOpeningBalanceInput, parseOpeningBalanceInput } from '../src/helpers.js';
import { renderApp } from '../src/views.js';

test('opening balance uses Indonesian separators and preserves both decimal digits', () => {
  assert.equal(formatOpeningBalanceInput(1004727), '1.004.727,00');
  assert.equal(formatOpeningBalanceInput('1004727.12'), '1.004.727,12');
  assert.equal(formatOpeningBalanceInput('99999999999999.98'), '99.999.999.999.999,98');

  assert.equal(parseOpeningBalanceInput('1.004.727,12'), '1004727.12');
  assert.equal(parseOpeningBalanceInput('1004727'), '1004727.00');
  assert.equal(parseOpeningBalanceInput('0,5'), '0.50');
  assert.equal(parseOpeningBalanceInput('-1.004.727,01'), '-1004727.01');
  for (const invalid of ['', '1.004.727,123', '1.004.727,1,2', '1004727.12', '100x']) {
    assert.equal(parseOpeningBalanceInput(invalid), null, invalid);
  }
});

test('cashbook forms and the cashflow page display the saved opening balance decimals', () => {
  const cashbook = { id: 'a', name: 'Rekening SKG', opening_balance: '1004727.12', opening_balance_date: '2026-12-01' };
  const state = {
    configured: true, session: { user: { email: 'staff@example.com' } }, profile: { workspace_id: 'w', role: 'staff' },
    month: '2026-12', today: '2026-12-04', tab: 'cashflow', cashbooks: [cashbook], selectedCashbookId: 'a',
    transactions: [], reimbursements: [], category: '', kind: '', search: '',
  };

  const opening = renderApp({ ...state, modal: { type: 'opening', row: cashbook } });
  assert.match(opening, /name="opening_balance"[^>]+inputmode="decimal"[^>]+value="1\.004\.727,12"/);
  assert.match(opening, /<h2>Rp\s*1\.004\.727,12<\/h2>/);
  assert.match(opening, /Saldo berjalan<\/span><strong>Rp\s*1\.004\.727,12<\/strong>/);

  const newCashbook = renderApp({ ...state, modal: { type: 'cashbook' } });
  assert.match(newCashbook, /name="opening_balance"[^>]+inputmode="decimal"[^>]+value="0,00"/);
});
