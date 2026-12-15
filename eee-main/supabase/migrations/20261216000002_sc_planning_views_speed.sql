-- M-178 — Supply Chain: make the M-177 planning views fast enough for the ERP.
--
-- On the real data (173,302 usage rows) mrp_usage_monthly took ~100 s and
-- mrp_order_requirement ~59 s, far over the API's statement time limit, so the
-- Materials page could not load them. Two causes:
--   1. PostgreSQL inlines CTEs that are used once, so the "find the sheet / find
--      the column" lookups (sc_find_dataset / sc_col) ran again for every row.
--      Fix: those CTEs are AS MATERIALIZED (computed once).
--   2. Per-row date / number parsing with regular expressions on 173k rows.
--      Fix: group by item and the "YYYY-MM" text first, then parse the few
--      thousand groups.
--   3. The read policies of M-176 called sc_has_perm() once per row (173k calls
--      for the usage sheet). Fix: the same check wrapped as (select …), which
--      PostgreSQL runs once per query. Who may read what does not change.
-- Same view names, same columns, same results; only the view definitions and the
-- read-policy expressions change. No table or data is touched.

create or replace view public.mrp_usage_monthly with (security_invoker = true) as
with ds as materialized (
  select public.sc_find_dataset(array['ItemCode', 'ReferenceDate', 'QtyUsed']) as id
), k as materialized (
  select ds.id,
         public.sc_col(ds.id, 'ItemCode')      as item,
         public.sc_col(ds.id, 'ReferenceDate') as dt,
         public.sc_col(ds.id, 'QtyUsed')       as qty
  from ds
), g as (
  -- One pass over the rows: raw item text × "YYYY-MM"; numbers summed directly, text numbers parsed.
  select r.data->>k.item      as item_raw,
         left(r.data->>k.dt, 7) as ym,
         sum(case when jsonb_typeof(r.data->k.qty) = 'number' then (r.data->k.qty)::numeric end) as q_num,
         sum(public.sc_num(r.data->k.qty)) filter (where jsonb_typeof(r.data->k.qty) = 'string') as q_text,
         count(*) filter (where jsonb_typeof(r.data->k.qty) = 'number')                          as n_num,
         count(public.sc_num(r.data->k.qty)) filter (where jsonb_typeof(r.data->k.qty) = 'string') as n_text
  from k
  join public.sc_dataset_row r on r.dataset_id = k.id
  group by 1, 2
)
select upper(btrim(item_raw))                    as item_code,
       left(ym, 4)::int                          as year,
       substr(ym, 6, 2)::int                     as month,
       sum(coalesce(q_num, 0) + coalesce(q_text, 0)) as qty_used,
       sum(n_num + n_text)::bigint               as transactions
from g
where btrim(coalesce(item_raw, '')) <> ''
  and ym ~ '^\d{4}-\d{2}$'
  and n_num + n_text > 0
group by 1, 2, 3;

create or replace view public.mrp_usage_meta with (security_invoker = true) as
with ds as materialized (
  select public.sc_find_dataset(array['ItemCode', 'ReferenceDate', 'QtyUsed']) as id
), k as materialized (
  select ds.id, public.sc_col(ds.id, 'ReferenceDate') as dt from ds
), range as (
  select min(left(r.data->>k.dt, 10)) filter (where r.data->>k.dt like '____-__-__%') as d_from,
         max(left(r.data->>k.dt, 10)) filter (where r.data->>k.dt like '____-__-__%') as d_through,
         count(*) as row_count
  from k join public.sc_dataset_row r on r.dataset_id = k.id
)
select d.id as dataset_id, d.source_file, d.source_sheet, d.created_at as imported_at, d.imported_row_count,
       range.row_count, range.d_from::date as data_from, range.d_through::date as data_through
from ds
join public.sc_dataset d on d.id = ds.id
cross join range;

create or replace view public.mrp_order_requirement with (security_invoker = true) as
with recursive so_ds as materialized (
  select public.sc_find_dataset(array['ItemCode', 'SalesOrderNo', 'PromiseDate', 'Balance Qty']) as id
), bom_ds as materialized (
  select public.sc_find_dataset(array['BillNo', 'ComponentItemCode', 'QuantityPerBill', 'CurrentBillRevision']) as id
), so_k as materialized (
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
), so_open as materialized (
  select * from so where balance > 0 and product <> ''
), bom_k as materialized (
  select b.id, public.sc_col(b.id, 'BillNo') as bill, public.sc_col(b.id, 'ComponentItemCode') as comp,
         public.sc_col(b.id, 'QuantityPerBill') as qty
  from bom_ds b
), bom as (
  select upper(btrim(r.data->>k.bill)) as bill,
         upper(btrim(r.data->>k.comp)) as component,
         public.sc_num(r.data->k.qty)  as qty_per
  from bom_k k
  join public.sc_dataset_row r on r.dataset_id = k.id
), bom_ok as materialized (
  select * from bom where bill <> '' and component <> '' and qty_per is not null
), bills as materialized (
  select distinct bill from bom_ok
), materials as materialized (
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

create or replace view public.mrp_order_meta with (security_invoker = true) as
with so_ds as materialized (
  select public.sc_find_dataset(array['ItemCode', 'SalesOrderNo', 'PromiseDate', 'Balance Qty']) as id
), bom_ds as materialized (
  select public.sc_find_dataset(array['BillNo', 'ComponentItemCode', 'QuantityPerBill', 'CurrentBillRevision']) as id
), k as materialized (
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

-- ── Read policies: same check, evaluated once per query instead of once per row ──
do $$
declare
  t text;
begin
  foreach t in array array['mrp_item', 'mrp_vendor', 'mrp_item_vendor', 'mrp_po_line', 'sc_dataset', 'sc_dataset_row'] loop
    execute format('alter policy %I on public.%I using ((select public.sc_has_perm(''purchasing'', ''view'')))', t || '_read', t);
  end loop;
end;
$$;
alter policy sc_change_log_read on public.sc_change_log using ((select public.sc_has_perm('purchasing', 'view')));
