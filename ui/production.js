import {t, locale, translateError} from './i18n.js';
import { renderCommunicationSettings, bindCommunicationSettings, openSettingsSection, documentSettings, restockSettings, channelState } from './communication-settings.js';

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const list = (value) => Array.isArray(value) ? value : [];
const apiRoot = (ctx) => `/api/stores/${encodeURIComponent(ctx.store)}`;
const stateKey = (ctx, prefix) => `${prefix}-${ctx.store}`;
const data = (ctx) => ctx.runtime.data || {};
const products = (ctx) => list(data(ctx).products);
const money = (ctx, amount, currency = ctx.runtime.currentStore?.currency || 'GBP') => new Intl.NumberFormat(locale(), { style: 'currency', currency }).format(Number(amount || 0) / 100);
const when = (value) => { const timestamp = typeof value === 'object' && value ? value.at || value.updatedAt || value.createdAt : value; return timestamp && Number.isFinite(Date.parse(timestamp)) ? new Date(timestamp).toLocaleString(locale(), { hour12: false }) : t('尚未同步'); };
const notice = (ctx) => `<div class="info-note" style="margin-bottom:20px">${ctx.icon('info', 17)}<span>${data(ctx).connection?.connected ? t('Shopify 已授权 · 最近同步：{time}',{time:escape(when(data(ctx).connection.lastSync))}) : t('尚未连接 Shopify。可以保存配置；商品与库存数据将在授权并同步后显示；付款订单由 Shopify Webhook 接收。')} ${t('配置按店铺独立保存。')}</span></div>`;
const heading = (title, description, actions = '') => `<div class="page-heading"><div><h1>${title}</h1><p class="page-description">${description}</p></div><div class="page-actions">${actions}</div></div>`;
const empty = (message, span = 1) => `<tr><td colspan="${span}"><div class="empty-state">${message}</div></td></tr>`;
const table = (headers, rows) => `<div class="table-wrap"><table class="data-table"><thead><tr>${headers.map((header) => `<th>${header}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
const button = (action, label, disabled = false, className = '') => `<button class="button ${className}" ${disabled ? 'disabled' : ''} data-production="${action}">${label}</button>`;
const field = (name, label, value = '', attributes = '') => `<label class="field">${label}<input class="input" name="${name}" value="${escape(value)}" ${attributes}></label>`;

function counts(ctx) {
  const jobs = list(data(ctx).jobs);
  return { products: products(ctx).length, documents: list(data(ctx).documents).length, subscriptions: list(data(ctx).subscriptions).filter((entry) => entry.active !== false).length, pending: jobs.filter((job) => ['queued', 'pending', 'running', 'processing', 'retry'].includes(job.status)).length, failed: jobs.filter((job) => job.status === 'failed').length };
}

function overview(ctx, analytics = false) {
  const count = counts(ctx);
  const metrics = data(ctx).metrics || {};
  const cards = [[t('已同步商品'), count.products, t('来自最近一次 Shopify 同步')], [t('已生成单据'), count.documents, t('已保存的真实单据')], [t('有效补货订阅'), count.subscriptions, t('当前店铺的订阅记录')], [t('待处理任务'), count.pending, t('{count} 个任务失败',{count:count.failed})]];
  const jobs = list(data(ctx).jobs).slice(0, 8);
  const orders = list(data(ctx).orders || metrics.recentOrders);
  return heading(analytics ? t('效果分析') : t('运营总览'), `${escape(ctx.runtime.currentStore?.name || t('当前店铺'))} · ${analytics ? t('仅显示已记录的数据，成交归因等待真实事件同步。') : t('查看商品同步、单据、补货订阅与后台任务。')}`, button('refresh', t('刷新数据'))) + notice(ctx)
    + `<section class="metric-grid">${cards.map(([label, value, caption]) => `<div class="metric-card"><div class="stat-label">${label}</div><div class="stat-value">${value}</div><div class="stat-change">${caption}</div></div>`).join('')}</section>`
    + (analytics ? `<section class="card mb-16"><div class="card-head"><h2>${t('订单归因')}</h2></div><div class="card-body">${Number.isSafeInteger(metrics.associatedSalesMinor) ? `<p>${t('已记录关联销售额：')}<strong>${money(ctx, metrics.associatedSalesMinor)}</strong></p>` : t('<p class="muted">尚无可验证的成交归因数据。配置保存、组件展示、邮件任务创建均不等于已完成购买。</p>')}</div></section>` : `<div class="module-grid">${[['shipping', t('运费管理'), t('配置地区、邮编与重量费率')], ['bundles', t('搭配销售'), t('基于真实 SKU 配置搭配组合')], ['documents', t('发票与单据'), t('创建报价并下载真实 PDF')], ['restock', t('补货提醒'), t('管理订阅名单和通知任务')]].map(([page, title, description]) => `<section class="card module-card"><h3 class="module-title">${title}</h3><p class="module-description">${description}</p>${button(`navigate:${page}`, t('打开模块'))}</section>`).join('')}</div>`)
    + `<section class="card mb-16"><div class="card-head"><h2>${t('最近后台任务')}</h2></div>${table([t('任务'), t('状态'), t('时间')], jobs.length ? jobs.map((job) => `<tr><td>${escape(t(job.type || job.kind || job.id))}</td><td>${escape(t(job.status || t('等待处理')))}</td><td>${escape(when(job.updated_at || job.updatedAt || job.created_at || job.createdAt))}</td></tr>`).join('') : empty(t('暂无后台任务'), 3))}</section>`
    + `<section class="card"><div class="card-head"><h2>${t('最近订单')}</h2></div>${table([t('订单'), t('金额'), t('时间')], orders.length ? orders.slice(0, 10).map((order) => `<tr><td>${escape(order.name || order.number || order.id)}</td><td>${money(ctx, order.totalMinor, order.currency)}</td><td>${escape(when(order.createdAt || order.created_at))}</td></tr>`).join('') : empty(t('等待 Shopify 付款订单事件，暂无可展示的真实订单'), 3))}</section>`;
}

function shipping(ctx) {
  const rules = list(ctx.read(stateKey(ctx, 'shipping-rules'), []));
  return heading(t('运费管理'), t('配置国家、邮编和重量费率；通过真实报价接口验证。'), button('new-rule', t('新建规则'), false, 'button-primary') + button('test-shipping', t('运费试算')) + button('register-carrier', t('注册结账运费'), !data(ctx).connection?.connected)) + notice(ctx)
    + `<section class="card">${table([t('规则名称'), t('目的地'), t('类型 / 重量'), t('费用'), t('状态'), t('操作')], rules.length ? rules.map((rule) => `<tr><td>${escape(rule.name)}</td><td>${escape(list(rule.countries).join(', '))}<small style="display:block">${escape(list(rule.postcodes).join(', ') || t('按国家覆盖'))}</small></td><td>${escape(t({weight:'重量区间固定价',flat:'固定运费',threshold:'满额免运费',remote:'偏远附加费',blocked:'禁运地区'}[rule.kind]||rule.kind))}${rule.max !== undefined ? ` · (${rule.min || 0}, ${rule.max}] kg` : ''}</td><td>${ctx.money(rule.price ?? Number(rule.priceMinor || 0) / 100)}</td><td>${rule.enabled !== false ? t('已启用配置') : t('已暂停')}</td><td><div class="row-actions">${button(`edit-rule:${rule.id}`, t('编辑'))}${button(`toggle-rule:${rule.id}`, rule.enabled !== false ? t('暂停') : t('启用'))}</div></td></tr>`).join('') : empty(t('尚无配送规则。请新建规则，并在试算通过后注册结账运费。'), 6))}</section><p class="app-footnote">${t('结账实时运费依赖店铺 CCS 资格。规则保存与 CarrierService 注册分别执行。')}</p>`;
}

function bundles(ctx) {
  const definitions = list(ctx.read(stateKey(ctx, 'commerce-bundles'), []));
  const catalog = products(ctx);
  const name = (variant) => catalog.find((product) => String(product.variantId || product.id) === variant)?.name || catalog.find((product) => String(product.variantId || product.id) === variant)?.title || variant;
  return heading(t('搭配销售'), t('使用当前店铺已同步的实际 SKU 建立组合。'), button('new-bundle', t('创建 SKU 组合'), !catalog.length, 'button-primary')) + notice(ctx)
    + (!catalog.length ? t('<div class="info-note mb-16">暂无真实商品。请在设置中连接 Shopify 并同步商品后创建组合。</div>') : '')
    + `<section class="card">${table([t('组合'), t('成员 SKU'), t('优惠配置'), t('状态'), t('操作')], definitions.length ? definitions.map((bundle) => `<tr><td>${escape(bundle.name)}</td><td>${list(bundle.members).map((member) => `${escape(name(member.variantId))} × ${member.quantity || 1}`).join('<br>')}</td><td>${bundle.discountType === 'fixed' ? money(ctx, bundle.discountAmountMinor) : `${bundle.discount || 0}%`}${bundle.discountType === 'buy_x_get_y' ? t('（配件折扣）') : ''}</td><td>${bundle.enabled !== false ? t('已保存配置') : t('已暂停')}<small style="display:block">${escape((()=>{const status=ctx.read(`discount-${bundle.id}`,null);return status?.status==='published'?t('已发布 · {type}',{type:status.kind==='function'?t('Plus 整组优惠'):t('原生买 X 享 Y')}):status?.status==='inactive'?t('结账优惠已停用'):t('结账优惠尚未发布');})())}</small></td><td>${button(`toggle-bundle:${bundle.id}`, bundle.enabled !== false ? t('暂停配置') : t('启用配置'))}${button(`publish-bundle:${bundle.id}`, bundle.enabled !== false ? t('发布结账优惠') : t('同步停用优惠'))}</td></tr>`).join('') : empty(t('尚未创建商品组合。'), 5))}</section><div class="info-note mt-16">${t('保存后点击“发布结账优惠”。整组折扣适用于 Shopify Plus；普通套餐可选择买 X 享 Y。发布后请用完整组合、缺件和额外商品购物车验证。')}</div>`;
}

function documents(ctx) {
  const documents = list(data(ctx).documents);
  const delivery=documentSettings(ctx).delivery;
  const deliveryReady=channelState(ctx,'documents',delivery.channel).ready;
  return heading(t('发票与单据'), t('查看已生成的单据；创建报价、下载 PDF 或创建邮件发送任务。'), button('settings-section:invoices', t('模板与渠道设置')) + button('new-quote', t('新建报价单'), false, 'button-primary')) + notice(ctx)
    + `<section class="card">${table([t('编号'), t('类型'), t('客户'), t('金额'), t('开具时间'), t('操作')], documents.length ? documents.map((document) => {
      const snapshot = document.snapshot || document;
      return `<tr><td>${escape(snapshot.number || document.id)}</td><td>${escape({ invoice: t('发票'), quote: t('报价'), credit: t('贷项通知单') }[snapshot.type] || snapshot.type)}</td><td>${escape(snapshot.customer?.name || snapshot.customer?.email || '—')}</td><td>${money(ctx, snapshot.totalMinor ?? snapshot.totals?.totalMinor, snapshot.currency)}</td><td>${escape(when(snapshot.issuedAt))}</td><td><div class="row-actions">${button(`pdf:${document.id}`, t('下载 PDF'))}${button(`send-document:${document.id}`, t(delivery.channel==='shopify_flow'?'发送至 Flow':'发送邮件'),!deliveryReady)}</div></td></tr>`;
    }).join('') : empty(t('尚无真实单据。可以创建报价单，或连接店铺后接收付款订单事件。'), 6))}</section>`;
}

function restock(ctx) {
  const subscriptions = list(data(ctx).subscriptions);
  const jobs = list(data(ctx).jobs);
  const configuration=restockSettings(ctx),ready=channelState(ctx,'restock',configuration.delivery.channel).ready;
  const status=subscription=>subscription.blockedReason==='flow_review_required'?t('需要核对 Flow 发送记录'):subscription.blockedReason==='marketing_consent_required'||subscription.status==='marketing_consent_required'?t('需要营销订阅'):subscription.status==='flow_submitted'?t('已交给 Flow'):subscription.status==='sent'?t('邮件服务已接受'):subscription.active===false?t('已停用'):t('有效订阅');
  return heading(t('补货提醒'), t('管理实际变体订阅；库存由 Shopify 同步，发送结果由任务状态确认。'), button('settings-section:restock', t('模板与渠道设置')) + button('new-subscription', t('登记到货提醒'), !products(ctx).length, 'button-primary') + button('refresh', t('刷新状态')) + button('toggle-restock', configuration.automatic ? t('暂停自动通知') : t('开启自动通知'),!configuration.automatic&&!ready)) + notice(ctx)
    + `<section class="card mb-16"><div class="card-head"><h2>${t('补货订阅')}</h2></div>${table([t('邮箱'), t('商品变体'), t('市场'), t('营销订阅'), t('状态')], subscriptions.length ? subscriptions.map((subscription) => `<tr><td>${escape(subscription.email)}</td><td>${escape(subscription.variant_id || subscription.variantId)}</td><td>${escape(subscription.market || '—')}</td><td>${t(subscription.marketingConsent?'已取得':'未取得')}</td><td>${status(subscription)}</td></tr>`).join('') : empty(t('暂无到货提醒订阅。'), 5))}</section>`
    + `<section class="card"><div class="card-head"><h2>${t('后台任务与通知状态')}</h2></div>${table([t('任务'), t('状态'), t('最近处理'), t('操作')], jobs.length ? jobs.map((job) => `<tr><td>${escape(t(job.type || job.kind || job.id))}</td><td>${escape(t(job.status || t('等待处理')))}</td><td>${escape(when(job.updated_at || job.updatedAt || job.created_at))}</td><td>${job.status === 'failed' ? button(`retry:${job.id}`, t('重试任务')) : '—'}</td></tr>`).join('') : empty(t('暂无通知任务；登记订阅不会立即伪称已经发信。'), 4))}</section>`;
}

function settings(ctx) {
  return heading(t('设置与集成'), t('管理客户通知、单据模板和 Shopify 原生应用关联。')) + renderCommunicationSettings(ctx);
}

export function renderProductionPage(ctx, page) {
  if (!ctx.store) return heading(t('尚未配置店铺'), t('请在服务端配置允许管理的 Shopify 店铺后重新加载。'));
  return ({ overview: () => overview(ctx), analytics: () => overview(ctx, true), shipping: () => shipping(ctx), bundles: () => bundles(ctx), documents: () => documents(ctx), restock: () => restock(ctx), settings: () => settings(ctx), storefront: () => heading(t('店铺前台组件'), t('前台组件必须安装到真实 Shopify 主题后验收。')) + notice(ctx) + t('<section class="card"><div class="empty-state">请先同步商品并完成主题扩展安装；当前不会显示虚构商品或模拟结账。</div></section>') }[page] || (() => overview(ctx)))();
}

async function refresh(ctx) { await ctx.runtime.hydrate(ctx.store); ctx.navigate(ctx.page || 'overview'); }
async function saveState(ctx, key, value) { ctx.persist(key, value); await ctx.flush(); }
function actionError(ctx, error) { if (!error.notified) ctx.toast(translateError(error.message) || t('操作失败，请重试')); }
function modalForm(ctx, title, html, onSave) { ctx.openModal(title, `<form id="modal-form">${html}</form>`, async (form) => { if (!form.reportValidity()) return false; await onSave(new FormData(form), form); }); }

function ruleEditor(ctx, previous) {
  const original = previous || {};
  modalForm(ctx, previous ? t('编辑配送规则') : t('新建配送规则'), field('name', t('规则名称'), original.name || '', 'required maxlength="100"')
    + `<div class="form-grid">${field('countries', t('目的地国家代码（用逗号分隔）'), list(original.countries).join(',') || ctx.runtime.currentStore?.country || 'GB', 'required')}
    <label class="field">${t('规则类型')}<select class="select" name="kind">${[['weight', t('重量区间固定价')], ['flat', t('固定运费')], ['threshold', t('满额免运费')], ['remote', t('偏远附加费')], ['blocked', t('禁运地区')]].map(([value, label]) => `<option value="${value}" ${original.kind === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
    ${field('min', t('重量下限 / kg（不含）'), original.min || 0, 'type="number" min="0" step="0.001" required')}${field('max', t('重量上限 / kg（含）'), original.max ?? 30, 'type="number" min="0.001" step="0.001" required')}${field('price', t('运费 / 店铺币种'), original.price ?? Number(original.priceMinor || 0) / 100, 'type="number" min="0" step="0.01" required')}${field('threshold', t('满额门槛（仅满额规则）'), original.threshold ?? Number(original.thresholdMinor || 0) / 100, 'type="number" min="0" step="0.01"')}</div>`
    + field('postcodes', t('匹配邮编（逗号分隔，可用 E1 * / IV*；留空覆盖国家）'), list(original.postcodes).join(', '))
    + field('excludePostcodes', t('排除邮编（逗号分隔）'), list(original.excludePostcodes).join(', '))
    + t('<p class="modal-description">满额规则只有在基础重量费率覆盖购物车时才生效。英国偏远地区需配置附加费或独立费率。</p>'), async (form) => {
      const kind = String(form.get('kind'));
      const parsePatterns = (name) => String(form.get(name) || '').split(',').map((value) => value.trim()).filter(Boolean);
      const rule = { ...original, id: original.id || `rule-${crypto.randomUUID()}`, name: String(form.get('name')).trim(), countries: String(form.get('countries')).toUpperCase().split(',').map((value) => value.trim()).filter(Boolean), kind, area: kind === 'remote' ? 'remote' : ctx.runtime.currentStore?.country === 'GB' ? 'main' : 'eu', price: kind === 'threshold' || kind === 'blocked' ? 0 : Number(form.get('price')), enabled: original.enabled !== false, postcodes: parsePatterns('postcodes'), excludePostcodes: parsePatterns('excludePostcodes') };
      delete rule.priceMinor; delete rule.thresholdMinor;
      if (['weight', 'flat'].includes(kind)) { rule.min = Number(form.get('min')); rule.max = Number(form.get('max')); }
      else { delete rule.min; delete rule.max; }
      if (kind === 'threshold') rule.threshold = Number(form.get('threshold'));
      const rules = list(ctx.read(stateKey(ctx, 'shipping-rules'), []));
      await saveState(ctx, stateKey(ctx, 'shipping-rules'), previous ? rules.map((entry) => entry.id === rule.id ? rule : entry) : [...rules, rule]);
      ctx.navigate('shipping'); ctx.toast(t('配送规则已保存到云端'));
    });
}

function newBundle(ctx) {
  const catalog = products(ctx).filter((product) => product.variantId);
  if (catalog.length < 2) return ctx.toast(t('请先同步至少两个可用的真实商品变体'));
  modalForm(ctx, t('创建实际 SKU 组合'), field('name', t('组合名称'), '', 'required maxlength="100"')
    + `<label class="field">${t('组合 SKU（至少选择两种）')}<select class="select" name="variants" multiple size="6" required>${catalog.map((product) => `<option value="${escape(product.variantId)}">${escape(product.name || product.title)} · ${escape(product.sku || product.variantId)}</option>`).join('')}</select></label>`
    + `<div class="form-grid"><label class="field">${t('优惠方式')}<select class="select" name="discountType"><option value="percentage">${t('整组折扣（精确生效需 Functions/Plus）')}</option><option value="fixed">${t('整组固定金额减免（Plus Functions）')}</option><option value="buy_x_get_y">${t('购买首个 SKU，第二个 SKU 享折扣（仅两种）')}</option></select></label>${field('discount', t('折扣百分比'), 10, 'type="number" min="0" max="100" step="0.01" required')}${field('fixedAmount', t('每组固定减免额（仅固定金额）'), 0, 'type="number" min="0" step="0.01"')}</div><p class="modal-description">${t('此处保存组合配置；结账优惠须通过后端真实发布并验证。')}</p>`, async (form) => {
      const selected = [...new Set(form.getAll('variants'))].map((variant) => catalog.find((product) => product.variantId === variant)).filter(Boolean);
      if (selected.length < 2) throw new Error(t('请选择至少两种不同的 SKU'));
      const type = String(form.get('discountType'));
      if (type === 'buy_x_get_y' && selected.length !== 2) throw new Error(t('原生买 X 送 Y 配置只能选择两个 SKU'));
      const members = selected.map((product) => ({ variantId: product.variantId, productId: String(product.productId || product.id), quantity: 1 }));
      const definition = { id: `bundle-${crypto.randomUUID()}`, name: String(form.get('name')).trim(), type: 'manual', members, products: [...new Set(members.map((member) => member.productId))], discountType: type, discount: Number(form.get('discount')), enabled: true };
      if (type !== 'buy_x_get_y') definition.currency = ctx.runtime.currentStore?.currency;
      if (type === 'fixed') definition.discountAmountMinor = Math.round(Number(form.get('fixedAmount')) * 100);
      if (type === 'buy_x_get_y') { definition.buy = members[0]; definition.get = members[1]; }
      await saveState(ctx, stateKey(ctx, 'commerce-bundles'), [...list(ctx.read(stateKey(ctx, 'commerce-bundles'), [])), definition]);
      ctx.navigate('bundles'); ctx.toast(t('SKU 组合配置已保存到云端'));
    });
}

export function bindProductionPage(ctx, page) {
  document.querySelectorAll('[data-production]').forEach((element) => element.addEventListener('click', async () => {
    const [action, ...parts] = element.dataset.production.split(':'); const identity = parts.join(':');
    try {
      if (action === 'navigate') return ctx.navigate(identity);
      if (action === 'settings-section') return openSettingsSection(ctx,identity);
      if (action === 'refresh') return await refresh(ctx);
      if (action === 'new-rule' || action === 'edit-rule') return ruleEditor(ctx, action === 'edit-rule' ? list(ctx.read(stateKey(ctx, 'shipping-rules'), [])).find((rule) => rule.id === identity) : null);
      if (action === 'toggle-rule' || action === 'toggle-bundle') {
        const key = stateKey(ctx, action === 'toggle-rule' ? 'shipping-rules' : 'commerce-bundles');
        await saveState(ctx, key, list(ctx.read(key, [])).map((entry) => entry.id === identity ? { ...entry, enabled: entry.enabled === false } : entry));
        ctx.navigate(page); return ctx.toast(t('配置已保存到云端'));
      }
      if (action === 'test-shipping') return modalForm(ctx, t('真实运费接口试算'), `<div class="form-grid">${field('country', t('国家代码'), ctx.runtime.currentStore?.country || 'GB', 'required')}${field('postcode', t('目的地邮编'), '', 'required')}${field('weight', t('总重量 / kg'), 15, 'type="number" min="0.001" step="0.001" required')}${field('amount', t('商品总额 / 店铺币种'), 299, 'type="number" min="0" step="0.01" required')}</div><div id="live-shipping-result" class="info-note">${t('试算将调用服务端规则引擎。')}</div>`, async (form) => {
        const result = await ctx.api(`${apiRoot(ctx)}/shipping/test`, { method: 'POST', body: { destination: { country: String(form.get('country')).toUpperCase(), postal_code: String(form.get('postcode')) }, items: [{ grams: Math.round(Number(form.get('weight')) * 1000), quantity: 1, price: Math.round(Number(form.get('amount')) * 100) }], currency: ctx.runtime.currentStore?.currency || 'GBP' } });
        ctx.openModal(t('运费试算结果'), list(result.rates).length ? list(result.rates).map((rate) => `<p>${escape(rate.service_name)}：<strong>${money(ctx, Number(rate.total_price), rate.currency)}</strong></p>`).join('') : t('<p>没有可用运费。请检查邮编、重量区间、禁运和偏远规则。</p>'));
      });
      if (action === 'register-carrier') { await ctx.api(`${apiRoot(ctx)}/carrier`, { method: 'POST', body: {} }); await refresh(ctx); return ctx.toast(t('CarrierService 注册请求已成功完成，请在 Shopify 配送区域核验')); }
      if (action === 'new-bundle') return newBundle(ctx);
      if (action === 'toggle-restock') { const key=stateKey(ctx,'commerce-restock'),previous=restockSettings(ctx),automatic=previous.automatic!==true; if(automatic&&!channelState(ctx,'restock',previous.delivery.channel).ready)throw new Error(t('所选渠道尚未就绪，请先完成发送渠道设置。')); await saveState(ctx,key,{...previous,automatic}); ctx.navigate('restock'); return ctx.toast(automatic?t('自动补货通知配置已开启；后台将核验库存与邮件服务'):t('自动补货通知已暂停')); }
      if (action === 'publish-bundle') { await ctx.api(`${apiRoot(ctx)}/bundles/${encodeURIComponent(identity)}/discount`, { method: 'POST', body: {} }); await refresh(ctx); return ctx.toast(t('结账优惠发布/停用请求已完成，请在 Shopify 后台核验')); }
      if (action === 'new-quote') return modalForm(ctx, t('创建真实报价单'), `<div class="form-grid">${field('customer', t('客户名称'), '', 'required')}${field('email', t('客户邮箱'), '', 'type="email" required')}${field('title', t('商品或服务名称'), '', 'required')}${field('quantity', t('数量'), 1, 'type="number" min="1" step="1" required')}${field('price', t('未税单价 / 店铺币种'), '', 'type="number" min="0" step="0.01" required')}${field('vat', t('VAT 税率 / %'), 0, 'type="number" min="0" max="100" step="0.01" required')}</div><p class="modal-description">${t('将创建真实报价文档；税率由你确认，系统不会据此申报税款。')}</p>`, async (form) => {
        await ctx.api(`${apiRoot(ctx)}/quotes`, { method: 'POST', body: { customer: { name: String(form.get('customer')), email: String(form.get('email')) }, currency: ctx.runtime.currentStore?.currency || 'GBP', lineItems: [{ title: String(form.get('title')), quantity: Number(form.get('quantity')), unitPriceMinor: Math.round(Number(form.get('price')) * 100), taxRate: Number(form.get('vat')) / 100 }] } });
        await refresh(ctx); ctx.toast(t('报价单已创建，可以下载 PDF'));
      });
      if (action === 'pdf') {
        const blob = await ctx.api(`${apiRoot(ctx)}/documents/${encodeURIComponent(identity)}.pdf`, { responseType: 'blob' });
        const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `document-${identity}.pdf`; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 60000); return ctx.toast(t('PDF 已下载'));
      }
      if (action === 'send-document') {
        const document = list(data(ctx).documents).find((entry) => entry.id === identity);
        const delivery=documentSettings(ctx).delivery;
        if(!channelState(ctx,'documents',delivery.channel).ready)throw new Error(t('所选渠道尚未就绪，请先完成发送渠道设置。'));
        return modalForm(ctx, t('创建单据发送任务'), field('to', t('收件人邮箱'), document?.snapshot?.customer?.email || '', 'type="email" required') + `<p class="modal-description">${t('确认后交给所选发送渠道处理；Flow 接收或邮件服务接受均不代表最终送达。')}</p>`, async (form) => { const result = await ctx.api(`${apiRoot(ctx)}/documents/${encodeURIComponent(identity)}/send`, { method: 'POST', body: { to: String(form.get('to')) } }); await refresh(ctx); ctx.toast(t('邮件任务已创建：{id}',{id:result.jobId})); });
      }
      if (action === 'new-subscription') { const configuration=restockSettings(ctx),defaultLanguage=configuration.languageMode==='fixed'?(configuration.language||configuration.fallbackLanguage):configuration.fallbackLanguage;return modalForm(ctx, t('登记到货提醒'), field('email', t('订阅者邮箱'), '', 'type="email" required') + `<label class="field">${t('商品变体')}<select class="select" name="variantId" required>${products(ctx).filter((product) => product.variantId).map((product) => `<option value="${escape(product.variantId)}">${escape(product.name || product.title)} · ${escape(product.sku || '')}</option>`).join('')}</select></label><div class="form-grid">${field('market', t('市场 / 国家代码'), ctx.runtime.currentStore?.country || 'GB', 'required')}<label class="field">${t('通知语言')}<select class="select" name="language">${[['de','Deutsch'],['en','English'],['fr','Français']].map(([value,label])=>`<option value="${value}" ${defaultLanguage.split('-')[0]===value?'selected':''}>${label}</option>`).join('')}</select></label></div><p class="modal-description">${t('客户语言未知时，使用到货提醒设置中的缺省语言。')}</p><label class="inline-check"><input type="checkbox" name="marketingConsent">${t('已另行取得营销邮件同意（可选）')}</label>`, async (form) => { await ctx.api(`${apiRoot(ctx)}/subscriptions`, { method: 'POST', body: { email: String(form.get('email')), variantId: String(form.get('variantId')), market: String(form.get('market')), language: String(form.get('language')), marketingConsent: form.has('marketingConsent') } }); await refresh(ctx); ctx.toast(t('到货提醒订阅已登记')); }); }
      if (action === 'retry') { const result = await ctx.api(`${apiRoot(ctx)}/jobs/${encodeURIComponent(identity)}/retry`, { method: 'POST', body: {} }); await refresh(ctx); return ctx.toast(t('重试任务已提交{id}',{id:result.jobId ? `: ${result.jobId}` : ''})); }
      if (action === 'sync') { const result = await ctx.api(`${apiRoot(ctx)}/sync`, { method: 'POST', body: {} }); await refresh(ctx); return ctx.toast(t('同步任务已创建：{id}，请刷新查看状态',{id:result.jobId})); }
      if (action === 'connect') {
        const result = await ctx.api(`${apiRoot(ctx)}/connect`, { method: 'POST', body: {} });
        if (result.connected === true) {
          await refresh(ctx);
          return ctx.toast(t('Shopify 店铺已连接，商品同步任务已创建，请刷新查看状态'));
        }
        const url = new URL(result.url);
        if (url.origin !== location.origin || url.pathname !== '/auth/start') throw new Error(t('服务器返回了无效的 Shopify 授权启动地址'));
        window.open(url.href, '_top');
      }
    } catch (error) { actionError(ctx, error); }
  }));
  if(page==='settings'&&document.querySelector('#communication-panel'))bindCommunicationSettings(ctx);
}
