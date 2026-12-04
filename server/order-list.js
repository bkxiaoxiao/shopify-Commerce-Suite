import {fail} from './security.js';
import {invoiceOrders,invoiceSellerReady} from './invoicing.js';

export const ORDER_LIST_PAGE_SIZE=20;

/** Read every cached order through bounded pages, independently of bootstrap caps. */
export async function orderListPage(store,shop,options={},settings={}){
  const raw=options.page??1,page=Number(raw),search=options.search??'',filter=options.filter??'all';
  if(!/^[1-9]\d*$/.test(String(raw))||!Number.isSafeInteger(page)||page>2147483647)fail(400,'Invalid order page');
  if(typeof search!=='string'||search.length>200||!['all','ready','invoiced','review'].includes(filter))fail(400,'Invalid order search or filter');
  // Counts and rows share one SQL snapshot; immutable invoice source keys also
  // link invoices that are older than the separate document-list limit.
  const {rows}=await store.pool.query(`WITH source AS (
    SELECT o.id,o.data,COALESCE(o.data->>'createdAt',o.data->>'issuedAt','') AS sort_at,
      d.id AS invoice_id,d.snapshot AS invoice_snapshot,
      COALESCE((o.data->>'id') ~ '^(gid://shopify/Order/)?[1-9][0-9]*$',false)
        AND $4::boolean AND COALESCE(o.data->'invoiceEligible'='true'::jsonb,false) AS can_issue
    FROM orders o LEFT JOIN documents d ON d.shop_id=o.shop_id
      AND d.source_key='invoice:' || regexp_replace(o.data->>'id','^gid://shopify/Order/','')
      AND d.snapshot->>'type'='invoice'
    WHERE o.shop_id=$1
  ), matched AS (
    SELECT * FROM source WHERE ($2='' OR strpos(lower(concat_ws(' ',data->>'name',data->>'id',data->'customer'->>'name',data->'customer'->>'email')),$2)>0)
      AND ($3='all' OR $3='invoiced' AND invoice_id IS NOT NULL
        OR $3='ready' AND invoice_id IS NULL AND can_issue
        OR $3='review' AND invoice_id IS NULL AND NOT can_issue)
  ), counts AS (SELECT count(*) AS total FROM matched), paging AS (
    SELECT total,GREATEST(1,LEAST($5::bigint,GREATEST(1,(total+19)/20))) AS page FROM counts
  ) SELECT total,page,(SELECT count(*) FROM source) AS unfiltered_total,
    COALESCE((SELECT jsonb_agg(to_jsonb(selected) ORDER BY selected.sort_at DESC,selected.id DESC)
      FROM (SELECT * FROM matched ORDER BY sort_at DESC,id DESC LIMIT 20 OFFSET (paging.page-1)*20) selected),'[]'::jsonb) AS items
    FROM paging`,[shop,search.trim().toLowerCase(),filter,invoiceSellerReady(settings),page]);
  const result=rows[0],total=Number(result.total),current=Number(result.page),items=result.items;
  const documents=items.filter(row=>row.invoice_id).map(row=>({id:row.invoice_id,snapshot:row.invoice_snapshot}));
  return {orders:invoiceOrders(items,documents,settings),total,unfilteredTotal:Number(result.unfiltered_total),page:current,pageSize:ORDER_LIST_PAGE_SIZE,pageCount:Math.max(1,Math.ceil(total/ORDER_LIST_PAGE_SIZE))};
}
