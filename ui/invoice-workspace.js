import { t, locale, registerTranslations, translateError } from './i18n.js';
import { documentSettings, channelState, openSettingsSection } from './communication-settings.js';
import { paginateRows, paginationMarkup, bindPagination } from './pagination.js';

registerTranslations({
  '优先从 Shopify 订单开票，也可按需手动创建发票。': 'Create invoices from Shopify orders, or enter a manual invoice when needed.',
  '从 Shopify 订单开票': 'From Shopify order',
  '手动创建发票': 'Manual invoice',
  'Shopify 订单': 'Shopify orders',
  '已生成的单据': 'Issued documents',
  '刷新 Shopify 订单': 'Refresh Shopify orders',
  '刷新导入状态': 'Refresh import status',
  '搜索订单或客户': 'Search orders or customers',
  '订单筛选': 'Order filter',
  '全部订单': 'All orders',
  '可以开票': 'Ready to invoice',
  '已开票': 'Invoiced',
  '需要检查': 'Needs review',
  '付款状态': 'Payment status',
  '已付款': 'Paid',
  '已授权': 'Authorized',
  '待付款': 'Pending payment',
  '部分付款': 'Partially paid',
  '已退款': 'Refunded',
  '部分退款': 'Partially refunded',
  '已作废': 'Voided',
  '客户资料未提供': 'Customer unavailable',
  '从订单生成发票': 'Generate invoice',
  '重新生成': 'Regenerate',
  '检查并重新生成发票': 'Review and regenerate invoice',
  '确认重新生成': 'Regenerate invoice',
  '正在重新生成…': 'Regenerating…',
  '刷新重新生成预览': 'Refresh preview',
  '沿用发票编号': 'Keep invoice number',
  '最新发票预览': 'Latest invoice preview',
  '将使用最新 Shopify 订单、模板和公司资料重新生成 PDF；保留原编号及旧版本，不会发送邮件。': 'Regenerate the PDF using the latest Shopify order, template and company details. Keep the original number and previous version. No email will be sent.',
  '手动发票使用已保存的商品和金额，更新为最新模板及公司资料；保留原编号及旧版本，不会发送邮件。': 'Keep the saved manual-invoice items and amounts, and apply the latest template and company details. Keep the original number and previous version. No email will be sent.',
  '订单、模板或公司资料变化后，请刷新预览再重新生成。': 'If the order, template or company details change, refresh this preview before regenerating.',
  '重新生成预览暂时不可用，请刷新后重试。': 'The regeneration preview is unavailable. Refresh and try again.',
  '发票已重新生成：{number}': 'Invoice regenerated: {number}',
  '开票日期': 'Invoice date',
  '订单日期': 'Order date',
  '发票': 'Invoice',
  '尚未开票': 'Not invoiced',
  '订单金额、商品和税额以 Shopify 完整记录为准，不在这里手动覆盖。': 'Amounts, items and taxes come from the complete Shopify order and cannot be overridden here.',
  '补齐开票主体后才可签发发票。': 'Complete the billing entity before issuing invoices.',
  '补齐开票主体': 'Complete billing details',
  '从 Shopify 获取开票信息': 'Import billing details from Shopify',
  '已从店铺资料补齐开票信息，请核对 VAT 注册号。': 'Billing details were filled from the store profile. Review the VAT number.',
  '需要公司名称、完整地址和国家代码。': 'A company name, billing address and country code are required.',
  '自动为新付款订单开票': 'Automatically invoice new paid orders',
  '此开关仅处理之后收到的新付款订单，不会批量签发历史订单。邮件发送由独立渠道设置控制。': 'This applies only to new paid-order events. It does not issue invoices for past orders. Email delivery is controlled separately.',
  '自动开票已开启': 'Automatic invoice creation enabled',
  '自动开票已暂停': 'Automatic invoice creation paused',
  '正在读取 Shopify 订单…': 'Loading Shopify orders…',
  '订单导入已排队，将自动更新列表。': 'Order import is queued. The list will update automatically.',
  '正在导入订单，尚未签发任何发票。': 'Importing orders. No invoices are issued by this import.',
  '订单导入遇到问题，请重新刷新或查看后台任务。': 'Order import needs attention. Refresh it or review the background jobs.',
  '正在检查全历史订单读取权限…': 'Checking full order-history access…',
  '已获全历史订单读取权限；刷新将导入全店订单，包含 60 天以前的订单。': 'Full order-history access is granted. Refresh to import all store orders, including orders older than 60 days.',
  '尚未授予全历史订单权限（read_all_orders）。请在 Shopify 应用配置中启用并发布该权限，批准后重新连接店铺，再刷新订单。': 'Full order-history access (read_all_orders) has not been granted. Enable and release this permission in the Shopify app configuration, approve it, reconnect the store, then refresh orders.',
  '无法确认全历史订单权限，请重新检查。': 'Full order-history access could not be confirmed. Check again.',
  '重新检查订单权限': 'Check order access again',
  '上次导入仅包含最近 60 天；请刷新以导入全店历史订单。': 'The previous import covered only the last 60 days. Refresh to import the full order history.',
  '全店历史订单导入已完成：{count} 条。': 'Full order-history import completed: {count} orders.',
  '已获历史订单读取权限；此店铺默认只导入 {year} 年订单。': 'Historical order access is granted. This store imports only orders from {year} by default.',
  '上次导入仅包含最近 60 天；请刷新以导入 {year} 年订单。': 'The previous import covered only the last 60 days. Refresh to import orders from {year}.',
  '{year} 年订单导入已完成：{count} 条。': 'Order import for {year} completed: {count} orders.',
  '正在导入 {year} 年订单，尚未签发任何发票。': 'Importing orders from {year}. This does not issue any invoices.',
  '订单导入已完成。': 'Order import completed.',
  '正在导入全店历史订单，尚未签发任何发票。': 'Importing the full order history. This does not issue any invoices.',
  '订单列表读取失败，请重试。': 'The order list could not be loaded. Try again.',
  '重试读取订单': 'Retry loading orders',
  '服务器返回了无效的订单分页数据。': 'The server returned invalid order-page data.',
  '全历史订单读取': 'Full order history',
  '最近订单导入：{time}': 'Last order import: {time}',
  '请先连接 Shopify，再读取现有订单。': 'Connect Shopify before importing existing orders.',
  '尚无已导入订单。刷新 Shopify 订单后即可从订单开票。': 'No orders have been imported yet. Refresh Shopify orders to start invoicing.',
  '没有符合筛选条件的订单。': 'No orders match these filters.',
  '第 {from}–{to} 条，共 {count} 条': 'Showing {from}–{to} of {count}',
  '上一页': 'Previous',
  '下一页': 'Next',
  '先查看订单': 'Review order first',
  '检查订单并签发发票': 'Review and issue invoice',
  '刷新订单预览': 'Refresh order preview',
  '签发发票': 'Issue invoice',
  '客户账单资料': 'Customer billing details',
  '商品明细': 'Line items',
  '未税金额': 'Net amount',
  '税额': 'Tax amount',
  '含税总额': 'Total including tax',
  '配送费': 'Shipping',
  '此操作创建发票，不会发送邮件。': 'This creates an invoice. It does not send an email.',
  '订单发生变化时，必须刷新并重新核对后再开票。': 'If the order changes, refresh and review it again before issuing the invoice.',
  '订单已有关联发票，未创建重复单据。': 'This order already has an invoice. No duplicate was created.',
  '发票已签发：{number}': 'Invoice issued: {number}',
  '订单预览缺少版本信息，请刷新后重试。': 'The order preview is missing its update time. Refresh it and try again.',
  '订单预览暂时不可用，请刷新后重试。': 'The order preview is unavailable. Refresh it and try again.',
  '订单数据需要核对，暂不能自动开票。': 'This order needs review before an invoice can be issued.',
  '手动发票': 'Manual invoice',
  '手动发票不会创建 Shopify 订单，也不会修改订单付款状态。': 'A manual invoice does not create a Shopify order or change payment status.',
  '客户账单地址（每行一段）': 'Customer billing address (one line per row)',
  '客户国家代码': 'Customer country code',
  '客户 VAT 注册号': 'Customer VAT number',
  '客户语言': 'Customer language',
  '未知，使用缺省德语': 'Unknown — use German fallback',
  '未知，使用缺省语言（{language}）': 'Unknown — use the fallback ({language})',
  '币种': 'Currency',
  '币种（店铺币种）': 'Currency (store currency)',
  '手动发票使用当前店铺币种。': 'Manual invoices use the current store currency.',
  '参考号（可选）': 'Reference (optional)',
  '商品 / 服务': 'Item / service',
  '未税单价': 'Net unit price',
  '本行 VAT 金额': 'VAT amount for this line',
  '添加商品行': 'Add line item',
  '删除此行': 'Remove line',
  '请填写实际税额；不征税的行请明确填写 0。': 'Enter the actual tax amount. Enter 0 explicitly for a line with no tax.',
  '金额应使用小数点，并符合所选币种的小数位数。': 'Use a decimal point and the number of decimal places allowed by the selected currency.',
  '请完成商品金额和税额，核对总额后签发。': 'Complete the line amounts and taxes, then review the total before issuing.',
  '请至少保留一个商品行。': 'Keep at least one line item.',
  '最多支持 200 个商品行。': 'A maximum of 200 line items is supported.',
  '请输入有效的三位币种代码。': 'Enter a valid three-letter currency code.',
  '请输入非负金额，最多保留 {digits} 位小数。': 'Enter a non-negative amount with at most {digits} decimal places.',
  '数量必须为正整数。': 'Quantity must be a positive integer.',
  '金额超出支持范围。': 'The amount exceeds the supported range.',
  '尚无已生成单据。先从 Shopify 订单开票，或手动创建发票。': 'No documents yet. Invoice a Shopify order or create a manual invoice.',
  '来源': 'Source',
  '手动': 'Manual',
  'Shopify 订单来源': 'Shopify order',
});
const errorCopy = {
  'Full order history requires read_all_orders and read_orders. Release the updated Shopify app permissions, approve them for this store, then retry.':'读取全店历史订单需要 read_all_orders 和 read_orders 权限。请发布更新后的 Shopify 应用权限，为此店铺批准权限后重试。',
  'Full order history requires the read_all_orders and read_orders permissions. Release the updated Shopify app permissions and reconnect this store.':'读取全店历史订单需要 read_all_orders 和 read_orders 权限。请发布更新后的 Shopify 应用权限，并重新连接此店铺。',
  'Invoice seller name is required':'请填写开票主体名称',
  'Invoice seller billing address is required':'请填写开票主体账单地址',
  'Invoice seller country code is required':'请填写开票主体国家代码',
  'Invoice customer name is required':'请填写客户姓名或名称',
  'Invoice customer billing address is required':'请填写客户账单地址',
  'Invoice customer email is invalid':'客户邮箱格式无效',
  'Manual invoice needs between one and 200 line items':'手动发票需要 1 至 200 个商品行',
  'Invoice line title is required':'请填写商品或服务名称',
  'Invoice line quantity must be at least one':'商品数量至少为 1',
  'Invoice line taxMinor or an explicit taxRate is required':'请填写商品行实际税额',
  'Invoice line tax amount does not reconcile with its tax rate':'商品行税额与税率不一致',
  'Manual invoice currency must be a supported ISO currency code':'手动发票必须使用受支持的 ISO 币种代码',
  'Order changed since preview. Refresh and review it before issuing an invoice.':'订单在预览后发生变化，请刷新并重新核对后再签发发票。',
  'Preview the current order before issuing an invoice.':'请先预览当前订单，再签发发票。',
  'Manual invoice currency must match the store currency':'手动发票币种必须与店铺币种一致',
  'This creation request was already used for a different invoice. Start a new manual invoice.':'此创建请求已用于另一张发票，请重新打开手动发票表单。',
  'Invoice changed since preview. Refresh and review it again.':'发票在预览后发生变化，请刷新预览并重新核对。',
  'Invoice settings changed since preview. Refresh and review it again.':'模板或开票资料在预览后发生变化，请刷新预览并重新核对。',
  'Order changed since regeneration preview. Refresh and review it again.':'订单在重新生成预览后发生变化，请刷新预览并重新核对。',
  'This regeneration request was already used for different inputs':'此重新生成请求已用于其他预览，请刷新预览后重试。',
  'Preview the invoice before regenerating it':'请先预览并核对发票，再重新生成。',
  'Only invoices can be regenerated':'只能重新生成发票。',
  'Regeneration cannot change the invoice currency':'重新生成时不能更改原发票的币种。',
  'Invalid document version':'单据版本无效，请刷新后重试。',
  'Invoice version range is exhausted':'发票版本已达到支持上限，请联系管理员。',
  'Regeneration must preserve the invoice identity, number, currency and issue date':'重新生成必须保留原发票的订单、编号、币种和开票日期。',
  'The order preview is missing its update time. Refresh it and try again.':'订单预览缺少更新时间，请刷新后重试。',
  'Invalid invoice regeneration request':'发票重新生成请求无效，请刷新预览后重试。',
  'Regeneration preview does not accept invoice overrides':'重新生成预览不能手动覆盖发票数据。',
  'Shopify returned a different order':'Shopify 返回的订单不一致，请刷新预览后重试。',
  'Choose a valid Shopify order':'请选择有效的 Shopify 订单',
  'The Shopify order is not currently paid':'此 Shopify 订单尚未付清',
  'Shopify order lifecycle data is incomplete':'Shopify 订单状态资料不完整',
  'Cancelled Shopify orders require financial review before invoicing':'已取消的订单需要核对后再开票',
  'Edited Shopify orders require financial review before invoicing':'已修改的订单需要核对后再开票',
  'Test Shopify orders cannot be issued as production invoices':'测试订单不能签发正式发票',
  'Estimated Shopify taxes must be finalized before invoicing':'请等待 Shopify 税额最终确认后再开票',
  'Already refunded Shopify orders require financial review before original invoicing':'已退款的订单需要核对后再签发原始发票',
  'Shopify order payment amounts are not fully settled':'Shopify 订单款项尚未全部结清',
  'The Shopify order has no customer or billing name':'Shopify 订单缺少客户或账单名称',
  'Shopify duties or additional charges require explicit financial normalization':'订单包含关税或其他费用，需要先核对金额明细',
  'Shopify tips require explicit financial normalization':'订单包含小费，需要先核对金额明细',
};
for(const [en,zh]of Object.entries(errorCopy))registerTranslations({[en]:{en,zh}});
for(const [source,en,zh]of [['invalid_order_id','Invalid Shopify order reference','Shopify 订单标识无效'],['already_invoiced','Already invoiced','已开票'],['seller_details_required','Complete the billing entity first','请先补齐开票主体'],['order_requires_review','Review the order before invoicing','开票前需要核对订单']])registerTranslations({[source]:{en,zh}});

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const endpoint=ctx=>`/api/stores/${encodeURIComponent(ctx.store)}`;
const records=ctx=>ctx.runtime.data||{};
const orders=ctx=>Array.isArray(records(ctx).orders)?records(ctx).orders:[];
const documents=ctx=>Array.isArray(records(ctx).documents)?records(ctx).documents:[];
const precision=currency=>new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits;
const money=(minor,currency)=>new Intl.NumberFormat(locale(),{style:'currency',currency}).format(Number(minor||0)/10**precision(currency));
const date=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString(locale(),{hour12:false}):'—';
const ownSettings=ctx=>documentSettings(ctx);
const sellerReady=ctx=>{const s=ownSettings(ctx).seller||{};return Boolean(s.name?.trim()&&Array.isArray(s.address)&&s.address.some(v=>String(v).trim())&&/^[A-Z]{2}$/.test(s.countryCode||''));};
const button=(action,label,disabled=false,primary=false)=>`<button type="button" class="button ${primary?'button-primary':''}" data-invoice-action="${esc(action)}" ${disabled?'disabled':''}>${t(label)}</button>`;
const field=(name,label,value='',attributes='')=>`<label class="field">${t(label)}<input class="input" name="${name}" value="${esc(value)}" ${attributes}></label>`;
const caption=source=>({paid:'已付款',authorized:'已授权',pending:'待付款',partially_paid:'部分付款',refunded:'已退款',partially_refunded:'部分退款',voided:'已作废'}[String(source||'').toLowerCase()]||source||'—');
const knownReasons=new Set([...Object.keys(errorCopy),'invalid_order_id','already_invoiced','seller_details_required','order_requires_review','补齐开票主体后才可签发发票。','先查看订单']);
const reasonText=reason=>knownReasons.has(reason)?translateError(t(reason)):t('订单数据需要核对，暂不能自动开票。');
const workspaceStates=new Map();
let pollTimer;
const requested = new Set();
const requesting = new Set();
const pollCounts = new Map();
const PAGE_SIZE=20;
function workspaceState(ctx){
  if(!workspaceStates.has(ctx.store))workspaceStates.set(ctx.store,{view:'orders',search:'',filter:'all',page:1,request:0,loading:false,accessRequested:false});
  return workspaceStates.get(ctx.store);
}
const serverOrders=ctx=>Boolean(records(ctx).ordersPage&&Array.isArray(records(ctx).ordersPage.orders));
const queryKey=state=>JSON.stringify([state.page,state.search.trim(),state.filter]);
function serverState(ctx){
  const state=workspaceState(ctx),source=records(ctx).ordersPage;
  if(state.source!==source){
    state.source=source;state.request++;state.loading=false;state.error=null;
    state.result=source;state.resultKey=JSON.stringify([source.page||1,'','all']);
  }
  return state;
}
function orderCount(ctx){return serverOrders(ctx)?serverState(ctx).result?.unfilteredTotal??records(ctx).ordersPage.unfilteredTotal??records(ctx).ordersPage.total:orders(ctx).length;}
function syncState(ctx){const raw=ctx.read('last-order-sync',{})||{};return {pending:raw.status==='running'&&raw.complete!==true,at:raw.complete?raw.updatedAt:null,error:raw.status==='failed'?(raw.lastErrorCode||'ORDER_SYNC_FAILED'):null,attempted:Boolean(raw.syncId),scope:raw.scope,year:Number.isSafeInteger(raw.year)?raw.year:null,count:raw.count||0,complete:raw.complete===true};}
function syncPending(ctx){return requesting.has(ctx.store)||syncState(ctx).pending===true;}
function importStatus(ctx){
  const sync=syncState(ctx),state=workspaceState(ctx),connected=records(ctx).connection?.connected===true,range=records(ctx).orderImportRange,yearRange=range?.scope==='year'&&Number.isSafeInteger(range.year);
  const heading=syncPending(ctx)?sync.scope==='year'&&sync.year?t('正在导入 {year} 年订单，尚未签发任何发票。',{year:sync.year}):t(sync.scope==='all'?'正在导入全店历史订单，尚未签发任何发票。':'正在导入订单，尚未签发任何发票。'):sync.error?t('订单导入遇到问题，请重新刷新或查看后台任务。'):sync.at?t('最近订单导入：{time}',{time:esc(date(sync.at))}):t(connected?'尚未同步':'请先连接 Shopify，再读取现有订单。');
  let access='';
  if(serverOrders(ctx)&&connected){
    access=state.access?.allOrders===true?yearRange?t('已获历史订单读取权限；此店铺默认只导入 {year} 年订单。',{year:range.year}):t('已获全历史订单读取权限；刷新将导入全店订单，包含 60 天以前的订单。'):state.access?.allOrders===false?t('尚未授予全历史订单权限（read_all_orders）。请在 Shopify 应用配置中启用并发布该权限，批准后重新连接店铺，再刷新订单。'):t(state.accessError?'无法确认全历史订单权限，请重新检查。':'正在检查全历史订单读取权限…');
    if(state.access?.allOrders===false||state.accessError)access+=` ${button('check-order-access','重新检查订单权限',state.accessLoading)}`;
  }
  const completion=sync.complete?(sync.scope==='all'?t('全店历史订单导入已完成：{count} 条。',{count:sync.count}):sync.scope==='year'?sync.year?t('{year} 年订单导入已完成：{count} 条。',{year:sync.year,count:sync.count}):t('订单导入已完成。'):yearRange?t('上次导入仅包含最近 60 天；请刷新以导入 {year} 年订单。',{year:range.year}):t('上次导入仅包含最近 60 天；请刷新以导入全店历史订单。')):'';
  return `<strong>${heading}</strong>${access?`<span>${access}</span>`:''}${completion?`<span>${completion}</span>`:''}`;
}
function updateOrderList(ctx){
  if(!stillVisible(ctx))return;
  const list=document.querySelector('#invoice-order-list');if(list){list.innerHTML=orderList(ctx);bindList(ctx);}
  document.querySelectorAll('[data-invoice-action="view:orders"] span').forEach(count=>count.textContent=String(orderCount(ctx)));
  const status=document.querySelector('.invoice-import-status');if(status){status.innerHTML=importStatus(ctx);bindList(ctx);}
  const refreshButton=document.querySelector('[data-invoice-action="sync-orders"]');
  if(refreshButton){refreshButton.textContent=t(syncPending(ctx)?'刷新导入状态':'刷新 Shopify 订单');refreshButton.disabled=records(ctx).connection?.connected!==true||workspaceState(ctx).access?.allOrders===false&&!syncPending(ctx);}
}
function validOrderPage(value){return value&&Array.isArray(value.orders)&&value.orders.length<=PAGE_SIZE&&Number.isSafeInteger(value.total)&&value.total>=0&&Number.isSafeInteger(value.unfilteredTotal)&&value.unfilteredTotal>=value.total&&Number.isSafeInteger(value.page)&&value.page>=1&&value.pageSize===PAGE_SIZE&&Number.isSafeInteger(value.pageCount)&&value.pageCount===Math.max(1,Math.ceil(value.total/PAGE_SIZE))&&value.page<=value.pageCount;}
async function loadOrderPage(ctx,{force=false}={}){
  if(!serverOrders(ctx))return;
  const state=serverState(ctx),key=queryKey(state);
  if(!force&&(state.resultKey===key||state.loading&&state.loadingKey===key))return;
  const request=++state.request,source=state.source;
  state.loading=true;state.loadingKey=key;state.error=null;updateOrderList(ctx);
  try{
    const params=new URLSearchParams({page:String(state.page),search:state.search.trim(),filter:state.filter});
    const result=await ctx.api(`${endpoint(ctx)}/orders?${params}`);
    if(!validOrderPage(result))throw new Error(t('服务器返回了无效的订单分页数据。'));
    if(state.request!==request||state.source!==source||queryKey(state)!==key)return;
    state.page=result.page;state.result=result;state.resultKey=queryKey(state);
  }catch(error){if(state.request===request){state.error=error;state.resultKey=null;}}
  finally{if(state.request===request){state.loading=false;updateOrderList(ctx);}}
}
async function loadOrderAccess(ctx,{force=false}={}){
  const state=workspaceState(ctx);
  if(!serverOrders(ctx)||records(ctx).connection?.connected!==true||state.accessLoading||state.accessRequested&&!force)return;
  state.accessRequested=true;state.accessLoading=true;state.accessError=false;
  try{
    const value=await ctx.api(`${endpoint(ctx)}/orders/access`);
    if(typeof value?.allOrders!=='boolean')throw new Error('Invalid order-access response');
    state.access={allOrders:value.allOrders};
  }catch{state.accessError=true;}
  finally{state.accessLoading=false;updateOrderList(ctx);}
  const sync=syncState(ctx);
  if(stillVisible(ctx)&&state.view==='orders'&&state.access?.allOrders===true&&!orderCount(ctx)&&!sync.attempted&&!sync.pending&&!requested.has(ctx.store))syncOrders(ctx,true).catch(error=>fail(ctx,error));
}
function eligibility(ctx,order){const linked=order.invoice;if(linked)return {eligible:false,reason:null};if(!sellerReady(ctx))return {eligible:false,reason:'补齐开票主体后才可签发发票。'};return order.invoiceEligibility||{eligible:order.invoiceEligible===true,reason:order.reviewReason||'先查看订单'};}
function orderHeading(){return `<thead><tr>${['订单','订单日期','客户','付款状态','金额','发票','操作'].map(label=>`<th>${t(label)}</th>`).join('')}</tr></thead>`;}
function orderList(ctx){
  const state=workspaceState(ctx),remote=serverOrders(ctx),needle=state.search.trim().toLowerCase();
  let visible,total,maxPage;
  if(remote){
    serverState(ctx);const result=state.resultKey===queryKey(state)?state.result:null;
    visible=result?.orders||[];total=result?.total||0;maxPage=result?.pageCount||1;
  }else{
    const filtered=orders(ctx).filter(order=>{
      if(needle&&![order.name,order.id,order.customer?.name,order.customer?.email].filter(Boolean).some(v=>String(v).toLowerCase().includes(needle)))return false;
      const status=eligibility(ctx,order);
      return state.filter==='all'||state.filter==='ready'&&status.eligible||state.filter==='invoiced'&&Boolean(order.invoice)||state.filter==='review'&&!order.invoice&&!status.eligible;
    });
    total=filtered.length;maxPage=Math.max(1,Math.ceil(total/PAGE_SIZE));state.page=Math.max(1,Math.min(state.page,maxPage));visible=filtered.slice((state.page-1)*PAGE_SIZE,state.page*PAGE_SIZE);
  }
  const rows=visible.length?visible.map(order=>{
    const state=eligibility(ctx,order),payment=String(order.financialStatus||'').toLowerCase();
    const invoice=order.invoice;
    return `<tr><td><strong>${esc(order.name||order.id)}</strong></td><td>${esc(date(order.createdAt||order.issuedAt))}</td><td>${esc(order.customer?.name||t('客户资料未提供'))}${order.customer?.email?`<small class="invoice-cell-detail">${esc(order.customer.email)}</small>`:''}</td><td><span class="badge badge-${payment==='paid'?'success':'neutral'}">${esc(t(caption(payment)))}</span></td><td>${esc(money(order.totalMinor,order.currency||ctx.runtime.currentStore?.currency||'EUR'))}</td><td>${invoice?`<strong>${esc(invoice.number)}</strong>`:t('尚未开票')}</td><td>${invoice?`<div class="row-actions invoice-row-actions">${button(`download:${invoice.id}`,'下载 PDF')}${button(`regenerate:${invoice.id}`,'重新生成',!sellerReady(ctx)||records(ctx).connection?.connected!==true)}</div>`:button(`issue-order:${order.id}`,'从订单生成发票',!state.eligible,true)}${!invoice&&state.reason?`<small class="invoice-cell-detail invoice-review-reason" title="${esc(state.reason)}">${esc(reasonText(state.reason))}</small>`:''}</td></tr>`;
  }).join(''):`<tr><td colspan="7"><div class="empty-state">${state.loading?t('正在读取 Shopify 订单…'):state.error?`${t('订单列表读取失败，请重试。')} ${button('reload-orders','重试读取订单')}`:t(orderCount(ctx)?'没有符合筛选条件的订单。':'尚无已导入订单。刷新 Shopify 订单后即可从订单开票。')}</div></td></tr>`;
  const waiting=remote&&(state.loading||state.resultKey!==queryKey(state));
  return `<div class="table-wrap"><table class="data-table" ${state.loading?'aria-busy="true"':''}>${orderHeading()}<tbody>${rows}</tbody></table></div><div class="invoice-pagination"><span role="status">${state.loading?t('正在读取 Shopify 订单…'):t('第 {from}–{to} 条，共 {count} 条',{from:total?(state.page-1)*PAGE_SIZE+1:0,to:Math.min(state.page*PAGE_SIZE,total),count:total})}</span><div>${button('previous-page','上一页',waiting||state.page<=1)}${button('next-page','下一页',waiting||state.page>=maxPage)}</div></div>`;
}
function ordersView(ctx){
  const state=workspaceState(ctx),pending=syncPending(ctx),connected=records(ctx).connection?.connected===true;
  return `<section class="card invoice-orders"><div class="invoice-orders-toolbar"><div class="invoice-order-filters"><label class="search-field">${ctx.icon('search',16)}<input name="orderSearch" type="search" placeholder="${t('搜索订单或客户')}" aria-label="${t('搜索订单或客户')}" value="${esc(state.search)}"></label><label class="sr-only" for="invoice-order-filter">${t('订单筛选')}</label><select id="invoice-order-filter" class="select" aria-label="${t('订单筛选')}">${[['all','全部订单'],['ready','可以开票'],['invoiced','已开票'],['review','需要检查']].map(([value,label])=>`<option value="${value}" ${value===state.filter?'selected':''}>${t(label)}</option>`).join('')}</select></div>${button('sync-orders',pending?'刷新导入状态':'刷新 Shopify 订单',!connected||state.access?.allOrders===false&&!pending)}</div><div class="invoice-import-status" role="status">${importStatus(ctx)}</div><p class="invoice-source-note">${t('订单金额、商品和税额以 Shopify 完整记录为准，不在这里手动覆盖。')}</p><div id="invoice-order-list">${orderList(ctx)}</div></section>`;
}
function documentsView(ctx){
  const delivery=ownSettings(ctx).delivery,ready=channelState(ctx,'documents',delivery.channel).ready;
  const window=paginateRows(ctx.store,'issued-documents',documents(ctx));
  const rows=window.items.length?window.items.map(document=>{
    const snapshot=document.snapshot||document;
    const source=snapshot.source==='manual'||!/^(?:gid:\/\/shopify\/Order\/)?[1-9]\d*$/.test(String(snapshot.orderId||''))?'手动':'Shopify 订单来源';
    return `<tr><td><strong>${esc(snapshot.number||document.id)}</strong></td><td>${esc(t({invoice:'发票',quote:'报价',credit:'贷项通知单'}[snapshot.type]||snapshot.type))}</td><td>${t(source)}</td><td>${esc(snapshot.customer?.name||snapshot.customer?.email||'—')}</td><td>${esc(money(snapshot.totalMinor??snapshot.totals?.totalMinor,snapshot.currency||ctx.runtime.currentStore?.currency||'EUR'))}</td><td>${esc(date(snapshot.issuedAt))}</td><td><div class="row-actions invoice-row-actions">${button(`download:${document.id}`,'下载 PDF')}${snapshot.type==='invoice'?button(`regenerate:${document.id}`,'重新生成',!sellerReady(ctx)||source==='Shopify 订单来源'&&records(ctx).connection?.connected!==true):''}<button type="button" class="button" data-production="send-document:${esc(document.id)}" ${ready?'':'disabled'}>${t(delivery.channel==='shopify_flow'?'发送至 Flow':'发送邮件')}</button></div></td></tr>`;
  }).join(''):`<tr><td colspan="7"><div class="empty-state">${t('尚无已生成单据。先从 Shopify 订单开票，或手动创建发票。')}</div></td></tr>`;
  return `<section class="card"><div class="table-wrap"><table class="data-table"><thead><tr>${['编号','类型','来源','客户','金额','开具时间','操作'].map(label=>`<th>${t(label)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>${paginationMarkup('issued-documents',window,t('已生成的单据'))}</section>`;
}

export function renderInvoiceWorkspace(ctx){
  const {view}=workspaceState(ctx),settings=ownSettings(ctx),ready=sellerReady(ctx);
  return `<div id="invoice-workspace" data-store="${esc(ctx.store)}"><div class="page-heading"><div><h1>${t('发票与单据')}</h1><p class="page-description">${t('优先从 Shopify 订单开票，也可按需手动创建发票。')}</p></div><div class="page-actions">${button('view:orders','从 Shopify 订单开票',false,true)}${button('manual-invoice','手动创建发票',!ready)}<button class="button" data-production="new-quote">${t('新建报价单')}</button><button class="button" data-production="settings-section:invoices">${t('模板与渠道设置')}</button></div></div>${!ready?`<section class="invoice-seller-required" role="status"><div><strong>${t('补齐开票主体后才可签发发票。')}</strong><p>${t('需要公司名称、完整地址和国家代码。')}</p></div><div class="row-actions">${button('import-seller','从 Shopify 获取开票信息',records(ctx).connection?.connected!==true)}${button('seller-settings','补齐开票主体')}</div></section>`:''}<section class="card invoice-automation"><label class="inline-check"><input type="checkbox" data-invoice-automatic ${settings.automaticInvoices?'checked':''} ${ready||settings.automaticInvoices?'':'disabled'}><strong>${t('自动为新付款订单开票')}</strong></label><p>${t('此开关仅处理之后收到的新付款订单，不会批量签发历史订单。邮件发送由独立渠道设置控制。')}</p></section><div class="invoice-view-tabs" role="tablist" aria-label="${t('发票与单据')}"><button type="button" id="invoice-tab-orders" role="tab" aria-controls="invoice-panel" tabindex="${view==='orders'?0:-1}" aria-selected="${view==='orders'}" data-invoice-action="view:orders">${t('Shopify 订单')} <span>${orderCount(ctx)}</span></button><button type="button" id="invoice-tab-documents" role="tab" aria-controls="invoice-panel" tabindex="${view==='documents'?0:-1}" aria-selected="${view==='documents'}" data-invoice-action="view:documents">${t('已生成的单据')} <span>${documents(ctx).length}</span></button></div><section id="invoice-panel" role="tabpanel" aria-labelledby="invoice-tab-${view}">${view==='orders'?ordersView(ctx):documentsView(ctx)}</section></div>`;
}

function fail(ctx,error){if(!error.notified)ctx.toast(translateError(error.message)||t('操作失败，请重试'));}
async function refresh(ctx){await ctx.runtime.hydrate(ctx.store);ctx.navigate('documents');}
function stillVisible(ctx){return document.querySelector('#invoice-workspace')?.dataset.store===ctx.store;}
function beginPolling(ctx){
  clearTimeout(pollTimer);
  if(!syncPending(ctx)){pollCounts.delete(ctx.store);return;}
  if(!['all','year'].includes(syncState(ctx).scope)&&(pollCounts.get(ctx.store)||0)>=40)return;
  pollTimer=setTimeout(async()=>{if(!stillVisible(ctx))return;pollCounts.set(ctx.store,(pollCounts.get(ctx.store)||0)+1);try{
    await ctx.runtime.hydrate(ctx.store);if(!stillVisible(ctx))return;
    if(serverOrders(ctx))await loadOrderPage(ctx,{force:true});else updateOrderList(ctx);
    beginPolling(ctx);
  }catch(error){fail(ctx,error);}},['all','year'].includes(syncState(ctx).scope)?5000:2200);
}
async function syncOrders(ctx,automatic=false){
  if(requesting.has(ctx.store))return;
  if(syncPending(ctx)){pollCounts.set(ctx.store,0);await refresh(ctx);return;}
  requested.add(ctx.store);requesting.add(ctx.store);
  pollCounts.set(ctx.store,0);
  if(!automatic)ctx.navigate('documents');
  try{await ctx.api(`${endpoint(ctx)}/orders/sync`,{method:'POST',body:{}});await ctx.runtime.hydrate(ctx.store);if(!automatic)ctx.toast(t('订单导入已排队，将自动更新列表。'));}
  finally{requesting.delete(ctx.store);if(stillVisible(ctx))ctx.navigate('documents');}
}
async function download(ctx,id){const blob=await ctx.api(`${endpoint(ctx)}/documents/${encodeURIComponent(id)}.pdf`,{responseType:'blob'});const url=URL.createObjectURL(blob),anchor=document.createElement('a');anchor.href=url;anchor.download=`invoice-${id}.pdf`;anchor.click();setTimeout(()=>URL.revokeObjectURL(url),60000);}

export async function regenerateInvoice(ctx,id){
  const preview=await ctx.api(`${endpoint(ctx)}/documents/${encodeURIComponent(id)}/regenerate/preview`,{method:'POST',body:{}});
  const snapshot=preview.snapshot;
  if(preview.documentId!==id||snapshot?.type!=='invoice'||!snapshot.number||typeof preview.html!=='string'||!preview.html.trim()||!Number.isInteger(preview.documentVersion)||preview.documentVersion<0||!Number.isInteger(preview.settingsRevision)||preview.settingsRevision<0||!['shopify','manual'].includes(preview.source)||preview.source==='shopify'&&(typeof preview.orderUpdatedAt!=='string'||!preview.orderUpdatedAt))throw new Error(t('重新生成预览暂时不可用，请刷新后重试。'));
  const idempotencyKey=crypto.randomUUID();
  let saving=false;
  const explanation=preview.source==='shopify'?'将使用最新 Shopify 订单、模板和公司资料重新生成 PDF；保留原编号及旧版本，不会发送邮件。':'手动发票使用已保存的商品和金额，更新为最新模板及公司资料；保留原编号及旧版本，不会发送邮件。';
  ctx.openModal(t('检查并重新生成发票'),`<div class="invoice-order-review invoice-regeneration-review"><div class="invoice-regeneration-number"><span>${t('沿用发票编号')}</span><strong>${esc(snapshot.number)}</strong></div><p class="invoice-no-email">${t(explanation)}</p><iframe class="invoice-regeneration-frame" title="${t('最新发票预览')}" sandbox="" referrerpolicy="no-referrer" srcdoc="${esc(preview.html)}"></iframe><p class="modal-description">${t('订单、模板或公司资料变化后，请刷新预览再重新生成。')}</p><button type="button" class="button" id="invoice-regenerate-refresh">${t('刷新重新生成预览')}</button></div>`,async()=>{
    if(saving)return false;
    saving=true;
    const save=document.querySelector('#modal-save');if(save){save.disabled=true;save.textContent=t('正在重新生成…');save.setAttribute('aria-busy','true');}
    const reload=document.querySelector('#invoice-regenerate-refresh');if(reload)reload.disabled=true;
    try{
      const result=await ctx.api(`${endpoint(ctx)}/documents/${encodeURIComponent(id)}/regenerate`,{method:'POST',headers:{'Idempotency-Key':idempotencyKey},body:{expectedDocumentVersion:preview.documentVersion,expectedSettingsRevision:preview.settingsRevision,expectedOrderUpdatedAt:preview.orderUpdatedAt??null}});
      await refresh(ctx);ctx.toast(t('发票已重新生成：{number}',{number:result.document?.snapshot?.number||snapshot.number}));
    }finally{saving=false;if(reload?.isConnected)reload.disabled=false;if(save?.isConnected){save.disabled=false;save.textContent=t('确认重新生成');save.removeAttribute('aria-busy');}}
  });
  const save=document.querySelector('#modal-save');if(save)save.textContent=t('确认重新生成');
  document.querySelector('#invoice-regenerate-refresh')?.addEventListener('click',async event=>{
    if(saving)return;
    const button=event.currentTarget;button.disabled=true;button.setAttribute('aria-busy','true');
    try{await regenerateInvoice(ctx,id);}catch(error){fail(ctx,error);}finally{if(button.isConnected){button.disabled=false;button.removeAttribute('aria-busy');}}
  });
}

export function readonlyOrder(order){
  const currency=order.currency,lines=order.lineItems||[];
  const tax=lines.reduce((sum,line)=>sum+Number(line.taxMinor||0),0)+Number(order.shippingTaxMinor||0);
  const customer=order.customer||{};
  return `<div class="invoice-review-reference"><strong>${esc(order.name||order.id)}</strong><span>${esc(date(order.createdAt||order.issuedAt))}</span></div><h3>${t('客户账单资料')}</h3><div class="invoice-billing-summary"><strong>${esc(customer.name)}</strong>${(customer.address||[]).map(line=>`<div>${esc(line)}</div>`).join('')}${customer.email?`<div>${esc(customer.email)}</div>`:''}${customer.vatNumber?`<div>VAT: ${esc(customer.vatNumber)}</div>`:''}</div><h3>${t('商品明细')}</h3><div class="table-wrap"><table class="data-table"><thead><tr>${['商品 / 服务','数量','未税金额','税额'].map(label=>`<th>${t(label)}</th>`).join('')}</tr></thead><tbody>${lines.map(line=>{const amount=(line.lineTotalMinor??line.unitPriceMinor*line.quantity)-(line.discountMinor||0)-(order.taxesIncluded?(line.taxMinor||0):0);return `<tr><td>${esc(line.title)}${line.sku?`<small class="invoice-cell-detail">${esc(line.sku)}</small>`:''}</td><td>${line.quantity}</td><td>${esc(money(amount,currency))}</td><td>${esc(money(line.taxMinor||0,currency))}</td></tr>`;}).join('')}${order.shippingMinor||order.shippingTaxMinor?`<tr><td>${t('配送费')}</td><td>—</td><td>${esc(money((order.shippingMinor||0)-(order.taxesIncluded?(order.shippingTaxMinor||0):0),currency))}</td><td>${esc(money(order.shippingTaxMinor||0,currency))}</td></tr>`:''}</tbody></table></div><div class="invoice-review-totals"><div><span>${t('未税金额')}</span><strong>${esc(money(order.totalMinor-tax,currency))}</strong></div><div><span>${t('税额')}</span><strong>${esc(money(tax,currency))}</strong></div><div><span>${t('含税总额')}</span><strong>${esc(money(order.totalMinor,currency))}</strong></div></div><p class="modal-description">${t('订单金额、商品和税额以 Shopify 完整记录为准，不在这里手动覆盖。')}</p>`;
}
async function orderInvoice(ctx,orderId){
  const result=await ctx.api(`${endpoint(ctx)}/invoices/from-order/preview`,{method:'POST',body:{orderId}});
  if(result.existingDocument){await refresh(ctx);ctx.toast(t('订单已有关联发票，未创建重复单据。'));return;}
  if(!result.sellerReady){openSettingsSection(ctx,'store');ctx.toast(t('补齐开票主体后才可签发发票。'));return;}
  const order=result.order;
  if(!order?.currency||!Array.isArray(order.lineItems))throw new Error(t('订单预览暂时不可用，请刷新后重试。'));
  if(!order.sourceUpdatedAt)throw new Error(t('订单预览缺少版本信息，请刷新后重试。'));
  ctx.openModal(t('检查订单并签发发票'),`<div class="invoice-order-review">${readonlyOrder(order)}<p class="invoice-no-email">${t('此操作创建发票，不会发送邮件。')}</p><p class="modal-description">${t('订单发生变化时，必须刷新并重新核对后再开票。')}</p><button type="button" class="button" id="invoice-refresh-preview">${t('刷新订单预览')}</button></div>`,async()=>{
    const created=await ctx.api(`${endpoint(ctx)}/invoices/from-order`,{method:'POST',body:{orderId,expectedUpdatedAt:order.sourceUpdatedAt}});
    await refresh(ctx);ctx.toast(created.reused?t('订单已有关联发票，未创建重复单据。'):t('发票已签发：{number}',{number:created.document?.snapshot?.number||created.document?.number||''}));
  });
  const save=document.querySelector('#modal-save');if(save)save.textContent=t('签发发票');
  document.querySelector('#invoice-refresh-preview')?.addEventListener('click',async()=>{try{await orderInvoice(ctx,orderId);}catch(error){fail(ctx,error);}});
}

export function decimalMinor(value,currency){
  const raw=String(value??'').trim(),digits=precision(currency);
  if(!/^\d+(?:\.\d+)?$/.test(raw))throw new Error(t('请输入非负金额，最多保留 {digits} 位小数。',{digits}));
  const [whole,fraction='']=raw.split('.');if(fraction.slice(digits).replace(/0/g,''))throw new Error(t('请输入非负金额，最多保留 {digits} 位小数。',{digits}));
  const result=BigInt(whole)*10n**BigInt(digits)+BigInt(fraction.slice(0,digits).padEnd(digits,'0')||'0');
  if(result>BigInt(Number.MAX_SAFE_INTEGER))throw new Error(t('金额超出支持范围。'));
  return Number(result);
}
function manualLine(index){return `<fieldset class="invoice-manual-line" data-manual-line="${index}"><div class="invoice-manual-description">${field(`title-${index}`,'商品 / 服务','','required maxlength="1000"')}${field(`sku-${index}`,'SKU','','maxlength="200"')}</div>${field(`quantity-${index}`,'数量',1,'type="number" min="1" step="1" required')}${field(`price-${index}`,'未税单价','','inputmode="decimal" required')}${field(`tax-${index}`,'本行 VAT 金额','','inputmode="decimal" required')}<button type="button" class="icon-button" data-remove-manual-line aria-label="${t('删除此行')}">×</button></fieldset>`;}
function manualPayload(ctx,form){
  const fields=new FormData(form),currency=String(fields.get('currency')||'').trim().toUpperCase();
  if(!/^[A-Z]{3}$/.test(currency))throw new Error(t('请输入有效的三位币种代码。'));
  try{precision(currency);}catch{throw new Error(t('请输入有效的三位币种代码。'));}
  const lineItems=[...form.querySelectorAll('[data-manual-line]')].map(row=>{const index=row.dataset.manualLine,quantity=Number(fields.get(`quantity-${index}`));if(!Number.isSafeInteger(quantity)||quantity<1)throw new Error(t('数量必须为正整数。'));return {title:String(fields.get(`title-${index}`)||'').trim(),sku:String(fields.get(`sku-${index}`)||'').trim(),quantity,unitPriceMinor:decimalMinor(fields.get(`price-${index}`),currency),taxMinor:decimalMinor(fields.get(`tax-${index}`),currency),discountMinor:0};});
  const total=lineItems.reduce((sum,line)=>sum+line.unitPriceMinor*line.quantity+line.taxMinor,0);if(!Number.isSafeInteger(total))throw new Error(t('金额超出支持范围。'));
  const customer={name:String(fields.get('customer')||'').trim(),email:String(fields.get('email')||'').trim(),address:String(fields.get('address')||'').split('\n').map(line=>line.trim()).filter(Boolean),countryCode:String(fields.get('countryCode')||'').trim().toUpperCase(),vatNumber:String(fields.get('vatNumber')||'').trim()};
  const customerLocale=String(fields.get('customerLocale')||'');
  return {customer,currency,...(customerLocale?{customerLocale}:{}),reference:String(fields.get('reference')||'').trim(),taxesIncluded:false,lineItems,shippingMinor:0,shippingTaxMinor:0};
}
function manualInvoice(ctx){
  if(!sellerReady(ctx)){openSettingsSection(ctx,'store');return;}
  let nextLine=1;
  const idempotencyKey=crypto.randomUUID();
  const currency=ctx.runtime.currentStore?.currency||'EUR';
  ctx.openModal(t('手动创建发票'),`<form id="manual-invoice-form"><p class="modal-description">${t('手动发票不会创建 Shopify 订单，也不会修改订单付款状态。')}</p><div class="form-grid">${field('customer','客户名称','','required maxlength="250"')}${field('email','客户邮箱','','type="email" maxlength="254"')}<label class="field">${t('客户账单地址（每行一段）')}<textarea class="input" name="address" rows="3" required></textarea></label>${field('countryCode','客户国家代码','','required minlength="2" maxlength="2" pattern="[A-Za-z]{2}" placeholder="DE"')}${field('vatNumber','客户 VAT 注册号','','maxlength="100"')}${field('currency','币种（店铺币种）',currency,'readonly')}<label class="field">${t('客户语言')}<select class="select" name="customerLocale"><option value="">${t('未知，使用缺省语言（{language}）',{language:({de:'Deutsch',en:'English',fr:'Français'}[ownSettings(ctx).fallbackLanguage]||ownSettings(ctx).fallbackLanguage||'Deutsch')})}</option><option value="de">Deutsch</option><option value="en">English</option><option value="fr">Français</option></select></label>${field('reference','参考号（可选）','','maxlength="200"')}</div><p class="invoice-source-note">${t('手动发票使用当前店铺币种。')}</p><div id="manual-invoice-lines">${manualLine(0)}</div><button type="button" class="button" id="manual-invoice-add">${t('添加商品行')}</button><p class="invoice-source-note">${t('请填写实际税额；不征税的行请明确填写 0。')} ${t('金额应使用小数点，并符合所选币种的小数位数。')}</p><div id="manual-invoice-total" class="invoice-review-totals" role="status">${t('请完成商品金额和税额，核对总额后签发。')}</div><p class="invoice-no-email">${t('此操作创建发票，不会发送邮件。')}</p></form>`,async form=>{
    if(!form.reportValidity())return false;
    const payload=manualPayload(ctx,form);
    const result=await ctx.api(`${endpoint(ctx)}/invoices/manual`,{method:'POST',headers:{'Idempotency-Key':idempotencyKey},body:payload});
    workspaceState(ctx).view='documents';await refresh(ctx);ctx.toast(t('发票已签发：{number}',{number:result.document?.snapshot?.number||result.document?.number||''}));
  });
  const form=document.querySelector('#manual-invoice-form'),save=document.querySelector('#modal-save');if(save)save.textContent=t('签发发票');
  const update=()=>{const target=form.querySelector('#manual-invoice-total');try{const payload=manualPayload(ctx,form),net=payload.lineItems.reduce((sum,line)=>sum+line.unitPriceMinor*line.quantity,0),tax=payload.lineItems.reduce((sum,line)=>sum+line.taxMinor,0);target.innerHTML=`<div><span>${t('未税金额')}</span><strong>${esc(money(net,payload.currency))}</strong></div><div><span>${t('税额')}</span><strong>${esc(money(tax,payload.currency))}</strong></div><div><span>${t('含税总额')}</span><strong>${esc(money(net+tax,payload.currency))}</strong></div>`;}catch{target.textContent=t('请完成商品金额和税额，核对总额后签发。');}};
  const bindRows=()=>form.querySelectorAll('[data-remove-manual-line]').forEach(button=>button.onclick=()=>{if(form.querySelectorAll('[data-manual-line]').length<=1)return ctx.toast(t('请至少保留一个商品行。'));button.closest('[data-manual-line]').remove();update();});
  form.addEventListener('input',update);
  form.querySelector('#manual-invoice-add').onclick=()=>{if(form.querySelectorAll('[data-manual-line]').length>=200)return ctx.toast(t('最多支持 200 个商品行。'));form.querySelector('#manual-invoice-lines').insertAdjacentHTML('beforeend',manualLine(nextLine++));bindRows();update();};
  bindRows();
}

function bindList(ctx){document.querySelectorAll('#invoice-workspace [data-invoice-action]').forEach(element=>{if(element.dataset.invoiceBound)return;element.dataset.invoiceBound='true';element.addEventListener('click',async()=>{
  const [action,...parts]=element.dataset.invoiceAction.split(':'),id=parts.join(':');
  element.disabled=true;
  try{
    if(action==='view'){workspaceState(ctx).view=id;ctx.navigate('documents');return;}
    if(action==='seller-settings'){openSettingsSection(ctx,'store');return;}
    if(action==='import-seller'){await ctx.api(`${endpoint(ctx)}/invoices/seller/import`,{method:'POST',body:{}});await refresh(ctx);ctx.toast(t('已从店铺资料补齐开票信息，请核对 VAT 注册号。'));return;}
    if(action==='manual-invoice'){manualInvoice(ctx);return;}
    if(action==='sync-orders'){await syncOrders(ctx);return;}
    if(action==='check-order-access'){await loadOrderAccess(ctx,{force:true});return;}
    if(action==='reload-orders'){await loadOrderPage(ctx,{force:true});return;}
    if(action==='issue-order'){await orderInvoice(ctx,id);return;}
    if(action==='download'){await download(ctx,id);return;}
    if(action==='regenerate'){await regenerateInvoice(ctx,id);return;}
    if(action==='previous-page'||action==='next-page'){const state=workspaceState(ctx);state.page+=action==='next-page'?1:-1;if(serverOrders(ctx))await loadOrderPage(ctx);else updateOrderList(ctx);}
  }catch(error){fail(ctx,error);}finally{if(element.isConnected)element.disabled=false;}
});});}

export function bindInvoiceWorkspace(ctx){
  bindList(ctx);
  bindPagination(document.querySelector('#invoice-workspace'),ctx.store,()=>ctx.rerender?ctx.rerender():ctx.navigate('documents'));
  const state=workspaceState(ctx);
  document.querySelectorAll('.invoice-view-tabs [role="tab"]').forEach(tab=>tab.onkeydown=event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();state.view=event.key==='Home'?'orders':event.key==='End'?'documents':state.view==='orders'?'documents':'orders';ctx.navigate('documents');document.querySelector(`#invoice-tab-${state.view}`)?.focus();});
  document.querySelector('[name="orderSearch"]')?.addEventListener('input',event=>{
    state.search=event.currentTarget.value;state.page=1;clearTimeout(state.searchTimer);
    if(serverOrders(ctx)){state.request++;state.loading=false;updateOrderList(ctx);state.searchTimer=setTimeout(()=>{if(stillVisible(ctx)&&state.view==='orders')loadOrderPage(ctx);},250);}else updateOrderList(ctx);
  });
  document.querySelector('#invoice-order-filter')?.addEventListener('change',event=>{state.filter=event.currentTarget.value;state.page=1;clearTimeout(state.searchTimer);if(serverOrders(ctx))loadOrderPage(ctx);else updateOrderList(ctx);});
  document.querySelector('[data-invoice-automatic]')?.addEventListener('change',async event=>{const control=event.currentTarget,previous=ownSettings(ctx);control.disabled=true;try{if(control.checked&&!sellerReady(ctx)){control.checked=false;openSettingsSection(ctx,'store');return;}const settings={...previous,automaticInvoices:control.checked},key=`commerce-documents-${ctx.store}`,stored=ctx.read(key,{settings:{}});ctx.persist(key,{...stored,settings});await ctx.flush();ctx.toast(t(settings.automaticInvoices?'自动开票已开启':'自动开票已暂停'));}catch(error){control.checked=previous.automaticInvoices===true;fail(ctx,error);}finally{if(control.isConnected)control.disabled=!sellerReady(ctx)&&!control.checked;}});
  beginPolling(ctx);
  const sync=syncState(ctx);
  if(state.view==='orders'&&serverOrders(ctx)){loadOrderPage(ctx);loadOrderAccess(ctx);}
  if(state.view==='orders'&&!serverOrders(ctx)&&records(ctx).connection?.connected===true&&!orders(ctx).length&&!sync.attempted&&!sync.pending&&!requested.has(ctx.store))syncOrders(ctx,true).catch(error=>fail(ctx,error));
}
