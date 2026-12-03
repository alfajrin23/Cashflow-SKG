begin;

-- Serialize removal with payments and edits of the same advance.
create function public.lock_cashflow_advance_on_reimbursement_delete() returns trigger
language plpgsql set search_path = public as $$
begin
  perform 1 from public.cashflow_transactions where id = old.transaction_id for update;
  return old;
end $$;
create trigger lock_cashflow_advance_on_reimbursement_delete
  before delete on public.cashflow_reimbursements
  for each row execute function public.lock_cashflow_advance_on_reimbursement_delete();

-- All selected advances are validated and paid in a single database transaction.
create function public.reimburse_cashflow_advances(selections jsonb, paid_on date)
returns setof public.cashflow_reimbursements
language plpgsql set search_path = public as $$
declare
  item jsonb;
  expense public.cashflow_transactions%rowtype;
  payment public.cashflow_reimbursements%rowtype;
  balance numeric;
  expected numeric;
begin
  if jsonb_typeof(selections) is distinct from 'array' or jsonb_array_length(selections) = 0 or paid_on is null then
    raise exception 'Pilih minimal satu dana talangan dan tanggal pembayaran';
  end if;
  if (select count(*) from jsonb_array_elements(selections)) <>
     (select count(distinct value->>'id') from jsonb_array_elements(selections)) then
    raise exception 'Daftar dana talangan tidak valid';
  end if;

  -- Stable ordering prevents deadlocks between simultaneous batch confirmations.
  for item in select value from jsonb_array_elements(selections) order by value->>'id' loop
    select * into expense from public.cashflow_transactions
      where id = (item->>'id')::uuid and workspace_id = public.current_workspace_id() for update;
    if not found or not expense.is_advance then
      raise exception 'Dana talangan tidak ditemukan. Muat ulang halaman dan coba lagi';
    end if;
    if paid_on < expense.transaction_date then
      raise exception 'Tanggal reimbursement tidak boleh sebelum tanggal transaksi';
    end if;
    select expense.amount - coalesce(sum(amount), 0) into balance
      from public.cashflow_reimbursements where transaction_id = expense.id;
    expected := (item->>'amount')::numeric;
    if balance <= 0 or expected is null or expected <> balance then
      raise exception 'Sisa dana talangan telah berubah. Muat ulang halaman dan periksa kembali';
    end if;
    insert into public.cashflow_reimbursements (workspace_id, transaction_id, payment_date, amount)
      values (expense.workspace_id, expense.id, paid_on, balance) returning * into payment;
    return next payment;
  end loop;
end $$;
revoke all on function public.reimburse_cashflow_advances(jsonb, date) from public, anon;
grant execute on function public.reimburse_cashflow_advances(jsonb, date) to authenticated;
commit;
