-- M-177 — Supply Chain: expected arrival on PO lines, usage history and order-based material needs.
--
-- Adds to M-176 (purely additive; nothing existing is removed or renamed):
--   mrp_po_line.eta          expected arrival date, filled in by purchasing in the ERP
--   mrp_po_open              re-created with the same columns plus eta at the end
--   mrp_usage_monthly        material usage per item and month, from the imported usage history sheet
--   mrp_usage_meta           which sheet the usage figures come from and the date range it covers
--   mrp_order_requirement    open sales orders × BOM (all levels) → raw material still needed, by due date
--   mrp_order_meta           which sales order / BOM sheets are used and their date range
--
-- The usage history, sales orders and BOM stay in the general tables they were
-- imported into (sc_dataset / sc_dataset_row). The views find the newest current
-- sheet by its column headers, so a re-import of the workbook is picked up
-- automatically:
--   usage history  headers ItemCode, ReferenceDate, QtyUsed
--   sales orders   headers ItemCode, SalesOrderNo, PromiseDate, Balance Qty
--   BOM            headers BillNo, ComponentItemCode, QuantityPerBill, CurrentBillRevision
-- All views are security_invoker: the caller needs purchasing.view, as for M-176.

-- ── Expected arrival on PO lines ─────────────────────────────────────────────
alter table public.mrp_po_line add column if not exists eta date;

-- Same columns as before (M-176 wrote them as l.*), eta appended at the end.
create or replace view public.mrp_po_open with (security_invoker = true) as
select
  l.id, l.po_no, l.item_code, l.line_no, l.order_date, l.description, l.vendor_name,
  l.ord_qty, l.unit_price, l.total, l.delivery_date, l.del_qty, l.status, l.notes, l.source,
  l.created_at, l.created_by, l.updated_at, l.updated_by,
  greatest(coalesce(l.ord_qty, 0) - coalesce(l.del_qty, 0), 0) as remaining,
  l.eta
from public.mrp_po_line l
where coalesce(l.ord_qty, 0) - coalesce(l.del_qty, 0) > 0
  and coalesce(l.status, '') !~* '^\s*(received|closed|cancel)';

-- ── Helpers for reading imported sheets by header ────────────────────────────
-- Newest current imported sheet that has every one of the given headers (case and spacing ignored).
create or replace function public.sc_find_dataset(p_labels text[])
returns bigint
language sql
stable
set search_path = public
as $$
  select d.id
  from sc_dataset d
  where d.is_current
    and not exists (
      select 1 from unnest(p_labels) want
      where not exists (
        select 1 from jsonb_array_elements(d.columns) c
        where lower(regexp_replace(btrim(c->>'label'), '\s+', ' ', 'g')) = lower(want)
      )
    )
  order by d.created_at desc, d.id desc
  limit 1;
$$;

-- Column key ("c7") of a header in an imported sheet; the first one when a header repeats.
create or replace function public.sc_col(p_dataset bigint, p_label text)
returns text
language sql
stable
set search_path = public
as $$
  select c->>'key'
  from sc_dataset d, jsonb_array_elements(d.columns) with ordinality as x(c, n)
  where d.id = p_dataset
    and lower(regexp_replace(btrim(c->>'label'), '\s+', ' ', 'g')) = lower(p_label)
  order by n
  limit 1;
$$;

-- A cell as a number / a date; null when it is not one (text, blank …).
create or replace function public.sc_num(p jsonb)
returns numeric
language sql
immutable
as $$
  select case
    when jsonb_typeof(p) = 'number' then (p #>> '{}')::numeric
    when jsonb_typeof(p) = 'string' and btrim(p #>> '{}') ~ '^-?[0-9]+(\.[0-9]+)?([eE][-+]?[0-9]+)?$' then btrim(p #>> '{}')::numeric
  end;
$$;

create or replace function public.sc_date(p jsonb)
returns date
language sql
immutable
as $$
  select case
    when jsonb_typeof(p) = 'string' and (p #>> '{}') ~ '^\d{4}-\d{2}-\d{2}' then left(p #>> '{}', 10)::date
  end;
$$;

grant execute on function public.sc_find_dataset(text[]), public.sc_col(bigint, text), public.sc_num(jsonb), public.sc_date(jsonb) to authenticated;
revoke all on function public.sc_find_dataset(text[]), public.sc_col(bigint, text) from anon;

-- ── Usage history ────────────────────────────────────────────────────────────
-- QtyUsed summed per item and calendar month of ReferenceDate.
create view public.mrp_usage_monthly with (security_invoker = true) as
with ds as (
  select public.sc_find_dataset(array['ItemCode', 'ReferenceDate', 'QtyUsed']) as id
), k as (
  select ds.id,
         public.sc_col(ds.id, 'ItemCode')      as item,
         public.sc_col(ds.id, 'ReferenceDate') as dt,
         public.sc_col(ds.id, 'QtyUsed')       as qty
  from ds
), r as (
  select upper(btrim(r.data->>k.item)) as item_code,
         public.sc_date(r.data->k.dt)   as ref_date,
         public.sc_num(r.data->k.qty)   as qty_used
  from k
  join public.sc_dataset_row r on r.dataset_id = k.id
)
select item_code,
       extract(year from ref_date)::int  as year,
       extract(month from ref_date)::int as month,
       sum(qty_used)                     as qty_used,
       count(*)                          as transactions
from r
where item_code <> '' and ref_date is not null and qty_used is not null
group by 1, 2, 3;

create view public.mrp_usage_meta with (security_invoker = true) as
with ds as (
  select public.sc_find_dataset(array['ItemCode', 'ReferenceDate', 'QtyUsed']) as id
), k as (
  select ds.id, public.sc_col(ds.id, 'ReferenceDate') as dt from ds
), range as (
  select min(public.sc_date(r.data->k.dt)) as data_from, max(public.sc_date(r.data->k.dt)) as data_through, count(*) as row_count
  from k join public.sc_dataset_row r on r.dataset_id = k.id
)
select d.id as dataset_id, d.source_file, d.source_sheet, d.created_at as imported_at, d.imported_row_count,
       range.row_count, range.data_from, range.data_through
from ds
join public.sc_dataset d on d.id = ds.id
cross join range;

-- ── Open sales orders × BOM → raw material still needed ──────────────────────
-- An order line counts while its Balance Qty > 0. The BOM is exploded through
-- every level: a component that is a material in mrp_item is counted (and not
-- exploded further); a component that has its own bill is exploded; anything
-- else (packaging and other items not tracked in the MRP) is left out.
-- Quantities: Balance Qty × QuantityPerBill at each level (the sheets use the
-- same unit for an order line and its bill, and for a sub-bill and its use).
create view public.mrp_order_requirement with (security_invoker = true) as
with recursive so_ds as (
  select public.sc_find_dataset(array['ItemCode', 'SalesOrderNo', 'PromiseDate', 'Balance Qty']) as id
), bom_ds as (
  select public.sc_find_dataset(array['BillNo', 'ComponentItemCode', 'QuantityPerBill', 'CurrentBillRevision']) as id
), so_k as (
  select s.id, public.sc_col(s.id, 'ItemCode') as item, public.sc_col(s.id, 'SalesOrderNo') as so_no,
         public.sc_col(s.id, 'PromiseDate') as promise, public.sc_col(s.id, 'Balance Qty') as bal
  from so_ds s
), so as (
  select upper(btrim(r.data->>k.item))     as product,
         btrim(r.data->>k.so_no)           as so_no,
         public.sc_date(r.data->k.promise) as promise_date,
         public.sc_num(r.data->k.bal)      as balance
  from so_k k
  join public.sc_dataset_row r on r.dataset_id = k.id
), so_open as (
  select * from so where balance > 0 and product <> ''
), bom_k as (
  select b.id, public.sc_col(b.id, 'BillNo') as bill, public.sc_col(b.id, 'ComponentItemCode') as comp,
         public.sc_col(b.id, 'QuantityPerBill') as qty
  from bom_ds b
), bom as (
  select upper(btrim(r.data->>k.bill)) as bill,
         upper(btrim(r.data->>k.comp)) as component,
         public.sc_num(r.data->k.qty)  as qty_per
  from bom_k k
  join public.sc_dataset_row r on r.dataset_id = k.id
), bom_ok as (
  select * from bom where bill <> '' and component <> '' and qty_per is not null
), bills as (
  select distinct bill from bom_ok
), materials as (
  select upper(btrim(item_code)) as code from public.mrp_item
), x (so_no, promise_date, component, qty, depth) as (
  select o.so_no, o.promise_date, b.component, o.balance * b.qty_per, 1
  from so_open o
  join bom_ok b on b.bill = o.product
  union all
  select x.so_no, x.promise_date, b.component, x.qty * b.qty_per, x.depth + 1
  from x
  join bom_ok b on b.bill = x.component
  where x.depth < 10
    and not exists (select 1 from materials m where m.code = x.component)
)
select x.component                                                                   as item_code,
       count(distinct x.so_no)                                                       as open_orders,
       sum(x.qty)                                                                    as qty_open,
       sum(x.qty) filter (where x.promise_date < current_date)                       as qty_overdue,
       sum(x.qty) filter (where x.promise_date >= current_date and x.promise_date < current_date + 7)  as qty_next_7,
       sum(x.qty) filter (where x.promise_date >= current_date and x.promise_date < current_date + 14) as qty_next_14,
       sum(x.qty) filter (where x.promise_date >= current_date and x.promise_date < current_date + 21) as qty_next_21,
       sum(x.qty) filter (where x.promise_date is null)                              as qty_no_date,
       min(x.promise_date)                                                           as earliest_promise
from x
where exists (select 1 from materials m where m.code = x.component)
group by x.component;

create view public.mrp_order_meta with (security_invoker = true) as
with so_ds as (
  select public.sc_find_dataset(array['ItemCode', 'SalesOrderNo', 'PromiseDate', 'Balance Qty']) as id
), bom_ds as (
  select public.sc_find_dataset(array['BillNo', 'ComponentItemCode', 'QuantityPerBill', 'CurrentBillRevision']) as id
), k as (
  select so_ds.id, public.sc_col(so_ds.id, 'SalesOrderNo') as so_no, public.sc_col(so_ds.id, 'OrderDate') as od,
         public.sc_col(so_ds.id, 'PromiseDate') as promise, public.sc_col(so_ds.id, 'Balance Qty') as bal
  from so_ds
), so as (
  select btrim(r.data->>k.so_no) as so_no, public.sc_date(r.data->k.od) as order_date,
         public.sc_date(r.data->k.promise) as promise_date, public.sc_num(r.data->k.bal) as balance
  from k join public.sc_dataset_row r on r.dataset_id = k.id
), agg as (
  select count(*) filter (where balance > 0)                 as so_open_lines,
         count(distinct so_no) filter (where balance > 0)    as so_open_orders,
         max(order_date)                                     as so_latest_order_date,
         max(promise_date) filter (where balance > 0)        as so_latest_promise_date
  from so
)
select s.id as so_dataset_id, s.source_file as so_source_file, s.source_sheet as so_source_sheet, s.created_at as so_imported_at,
       agg.so_open_lines, agg.so_open_orders, agg.so_latest_order_date, agg.so_latest_promise_date,
       b.id as bom_dataset_id, b.source_sheet as bom_source_sheet, b.created_at as bom_imported_at
from so_ds
left join public.sc_dataset s on s.id = so_ds.id
cross join bom_ds
left join public.sc_dataset b on b.id = bom_ds.id
cross join agg;

grant select on public.mrp_usage_monthly, public.mrp_usage_meta, public.mrp_order_requirement, public.mrp_order_meta to authenticated;
revoke all on public.mrp_usage_monthly, public.mrp_usage_meta, public.mrp_order_requirement, public.mrp_order_meta from anon;
