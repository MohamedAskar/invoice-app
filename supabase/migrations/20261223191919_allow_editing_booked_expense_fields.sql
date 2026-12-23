-- Allow editing descriptive and accounting fields on booked expenses while
-- keeping voided records, status downgrade (booked -> needs_review), identity
-- metadata (user_id, currency, source), Gmail provenance, and attached receipts
-- immutable.
create or replace function public.enforce_expense_lifecycle()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.status = 'voided' then
    raise exception 'A voided expense is immutable';
  end if;

  if tg_op = 'UPDATE' and old.status = 'booked' then
    if new.status not in ('booked', 'voided') then
      raise exception 'A booked expense cannot return to review';
    end if;

    if new.user_id is distinct from old.user_id
      or new.currency is distinct from old.currency
      or new.source is distinct from old.source then
      raise exception 'Booked expense ownership and source metadata are immutable';
    end if;

    if new.status = 'voided' and (
      new.vendor is distinct from old.vendor
      or new.vendor_invoice_number is distinct from old.vendor_invoice_number
      or new.category is distinct from old.category
      or new.description is distinct from old.description
      or new.expense_date is distinct from old.expense_date
      or new.paid_date is distinct from old.paid_date
      or new.net_amount is distinct from old.net_amount
      or new.vat_amount is distinct from old.vat_amount
      or new.notes is distinct from old.notes
    ) then
      raise exception 'A booked expense cannot be edited while voiding';
    end if;
  end if;

  if new.status = 'booked' then
    -- For UPDATE this is re-entrant with the row lock acquired by the update
    -- itself. Keeping it explicit documents the shared boundary with the
    -- document trigger and makes the relationship resilient to future paths.
    perform 1
    from public.expenses expense
    where expense.id = new.id
    for update;

    if not exists (
      select 1
      from public.expense_documents document
      where document.expense_id = new.id
    ) then
      raise exception 'At least one receipt document is required before booking an expense';
    end if;
  end if;

  return new;
end;
$$;
