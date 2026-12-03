import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

test('batch reimbursements are atomic, scoped, and settle each remaining balance', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create schema auth;
      create table auth.users (id uuid primary key);
      create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
      create table public.workspaces (id uuid primary key);
      insert into public.workspaces values ('00000000-0000-0000-0000-000000000001'), ('00000000-0000-0000-0000-000000000002');
      create function public.current_workspace_id() returns uuid language sql as $$ select '00000000-0000-0000-0000-000000000001'::uuid $$;
      create function public.write_input_log() returns trigger language plpgsql as $$ begin if tg_op = 'DELETE' then return old; else return new; end if; end $$;
      create table public.cashflow_transactions (id uuid primary key, workspace_id uuid not null, account_id uuid not null, transaction_date date not null, kind text not null, amount numeric not null);
      grant usage on schema public to authenticated;
      grant select, insert, update, delete on public.cashflow_transactions to authenticated;
      alter table public.cashflow_transactions enable row level security;
      create policy member on public.cashflow_transactions for all to authenticated using (workspace_id = public.current_workspace_id()) with check (workspace_id = public.current_workspace_id());
    `);
    for (const path of ['supabase/migrations/20261203_cashflow_advances.sql', 'supabase/migrations/20261204_cashflow_batch_reimbursements.sql']) {
      await db.exec(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
    }
    await db.exec(`insert into public.cashflow_transactions (id, workspace_id, account_id, transaction_date, kind, amount, is_advance) values
      ('10000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','2026-12-01','debit',500000,true),
      ('10000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','2026-12-02','debit',300000,true),
      ('10000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000001','2026-12-02','debit',100000,true);
      set role authenticated;`);
    const id1 = '10000000-0000-0000-0000-000000000001';
    const id2 = '10000000-0000-0000-0000-000000000002';
    const id3 = '10000000-0000-0000-0000-000000000003';
    await db.query(`insert into public.cashflow_reimbursements (workspace_id, transaction_id, payment_date, amount) values (public.current_workspace_id(), $1, '2026-12-03', 200000)`, [id1]);
    const batch = (rows, date = '2026-12-04') => db.query('select * from public.reimburse_cashflow_advances($1::jsonb, $2::date)', [JSON.stringify(rows), date]);
    await assert.rejects(batch([{ id: id1, amount: 300000 }, { id: id2, amount: 200000 }]), /berubah/);
    let result = await db.query('select count(*)::int as count from public.cashflow_reimbursements');
    assert.equal(result.rows[0].count, 1, 'a failed batch rolls back all inserts');
    await assert.rejects(batch([{ id: id1, amount: 300000 }], '2026-11-30'), /tanggal transaksi/);
    await assert.rejects(batch([{ id: id3, amount: 100000 }]), /tidak ditemukan/);
    await assert.rejects(batch([{ id: id1, amount: 300000 }, { id: id1, amount: 300000 }]), /tidak valid/);
    result = await batch([{ id: id1, amount: 300000 }, { id: id2, amount: 300000 }]);
    assert.equal(result.rows.length, 2);
    result = await db.query('select transaction_id, sum(amount)::int as paid from public.cashflow_reimbursements group by transaction_id order by transaction_id');
    assert.deepEqual(result.rows.map((row) => row.paid), [500000, 300000]);
    await assert.rejects(batch([{ id: id1, amount: 300000 }]), /berubah/);
  } finally { await db.close(); }
});
