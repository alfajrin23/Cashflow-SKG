begin;
alter table public.cashflow_transactions add column if not exists is_advance boolean not null default false;
alter table public.cashflow_transactions add constraint cashflow_advance_debit_check check (not is_advance or kind = 'debit');

create table public.cashflow_reimbursements (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  transaction_id uuid not null references public.cashflow_transactions(id) on delete restrict,
  payment_date date not null,
  amount numeric(16,2) not null check (amount > 0),
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create index cashflow_reimbursements_transaction_idx on public.cashflow_reimbursements (transaction_id, payment_date);
alter table public.cashflow_reimbursements enable row level security;
revoke all on public.cashflow_reimbursements from anon;
grant select, insert, delete on public.cashflow_reimbursements to authenticated;
create policy cashflow_workspace_member on public.cashflow_reimbursements for all to authenticated
  using (workspace_id = (select public.current_workspace_id()))
  with check (workspace_id = (select public.current_workspace_id()));

-- Lock the original expense so simultaneous repayments cannot exceed the advance.
create function public.validate_cashflow_reimbursement() returns trigger language plpgsql set search_path = public as $$
declare expense public.cashflow_transactions%rowtype; paid numeric;
begin
  select * into expense from public.cashflow_transactions where id = new.transaction_id for update;
  if not found or expense.workspace_id <> new.workspace_id or not expense.is_advance then
    raise exception 'Transaksi dana talangan tidak ditemukan dalam workspace ini';
  end if;
  if new.payment_date < expense.transaction_date then
    raise exception 'Tanggal reimbursement tidak boleh sebelum tanggal transaksi';
  end if;
  select coalesce(sum(amount), 0) into paid from public.cashflow_reimbursements where transaction_id = new.transaction_id;
  if paid + new.amount > expense.amount then raise exception 'Reimbursement melebihi sisa dana talangan'; end if;
  return new;
end $$;
create trigger validate_cashflow_reimbursement before insert on public.cashflow_reimbursements
  for each row execute function public.validate_cashflow_reimbursement();

create function public.validate_cashflow_advance_edit() returns trigger language plpgsql set search_path = public as $$
declare paid numeric; earliest date;
begin
  select coalesce(sum(amount), 0), min(payment_date) into paid, earliest
    from public.cashflow_reimbursements where transaction_id = old.id;
  if earliest is not null and (not new.is_advance or new.kind <> 'debit' or new.account_id <> old.account_id
      or new.workspace_id <> old.workspace_id or new.amount < paid or new.transaction_date > earliest) then
    raise exception 'Transaksi memiliki reimbursement. Hapus reimbursement terlebih dahulu atau pertahankan buku kas dan nilai yang valid';
  end if;
  return new;
end $$;
create trigger validate_cashflow_advance_edit before update on public.cashflow_transactions
  for each row execute function public.validate_cashflow_advance_edit();
create trigger capture_input_log after insert or delete on public.cashflow_reimbursements
  for each row execute function public.write_input_log();
commit;
