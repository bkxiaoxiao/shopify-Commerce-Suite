import {randomBytes,createHash} from 'node:crypto';
import {seal,unseal,fail,verifyOAuthHmac,safeEqual,cookies,signToken,verifyToken} from './security.js';

export class ShopifyService {
  constructor(config,store,fetcher=fetch){this.config=config;this.store=store;this.fetch=fetcher;}
  findShop(domain){return this.config.stores.find(s=>s.domain===domain);}
  credentials(shop){if(this.config.mode==='demo')fail(412,'演示模式不会连接真实 Shopify，请配置正式应用模式');if(!this.config.allowlist.has(shop))fail(403,'Shop not allowed');const c=this.config.credentialsFor(shop);if(!c.apiKey||!c.apiSecret)fail(412,'此店铺尚未配置 Shopify 应用凭据');return c;}
  async begin(storeId){const s=this.config.stores.find(s=>s.id===storeId);if(!s?.domain)fail(412,'请先配置店铺域名');const credential=this.credentials(s.domain),state=randomBytes(32).toString('base64url');await this.store.nonce(createHash('sha256').update(state).digest('hex'),s.id,new Date(Date.now()+600000));const url=new URL(`https://${s.domain}/admin/oauth/authorize`);url.search=new URLSearchParams({client_id:credential.apiKey,scope:this.config.shopifyScopes,redirect_uri:`${this.config.appUrl}/auth/callback`,state,'expiring':'1'}).toString();return {url:url.href,cookie:`cs_oauth=${signToken({state,storeId:s.id},this.config.authSecret,600)}; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=600${this.config.production?'; Secure':''}`};}
  async tokenRequest(shop,body){
    const c=this.credentials(shop),clientCredentials=body.grant_type==='client_credentials';
    // Shopify ignores scopes sent to this grant: only the installation's
    // approved scopes are carried by the returned token.
    const payload={client_id:c.apiKey,client_secret:c.apiSecret,...(clientCredentials?{grant_type:'client_credentials'}:body)};
    const response=await this.fetch(`https://${shop}/admin/oauth/access_token`,{method:'POST',headers:{'Content-Type':clientCredentials?'application/x-www-form-urlencoded':'application/json'},body:clientCredentials?new URLSearchParams(payload).toString():JSON.stringify(payload),signal:AbortSignal.timeout(15000)});
    if(!response.ok)fail([400,401,403].includes(response.status)?412:502,clientCredentials?'Shopify 组织授权失败，请确认 App 已安装到同一组织的此店铺，再重新连接':'Shopify 授权失败，请重新连接店铺');
    let token;try{token=await response.json();}catch{fail(502,'Shopify 授权响应格式无效，未保存此凭据');}
    const seconds=Number(token?.expires_in);
    if(typeof token?.access_token!=='string'||!token.access_token||!Number.isSafeInteger(seconds)||seconds<=60||!Number.isSafeInteger(Date.now()+seconds*1000))fail(502,'Shopify 未返回有效的限时授权，未保存此凭据');
    if(clientCredentials)return {access_token:token.access_token,scope:token.scope,expires_in:seconds,expiresAt:Date.now()+seconds*1000,strategy:'client_credentials'};
    if(typeof token.refresh_token!=='string'||!token.refresh_token)fail(502,'Shopify 未返回可续期离线授权，未保存此凭据');
    return {...token,expiresAt:Date.now()+seconds*1000,refreshExpiresAt:Date.now()+Number(token.refresh_token_expires_in||7776000)*1000,strategy:'oauth'};
  }
  verifyGrantedScopes(value){
    if(typeof value!=='string')fail(412,'Shopify 未返回已批准权限，未保存授权');
    const granted=new Set(value.split(',').map(s=>s.trim()).filter(Boolean));
    const missing=this.config.shopifyScopes.split(',').map(s=>s.trim()).filter(s=>s&&!granted.has(s)&&!(s.startsWith('read_')&&granted.has(`write_${s.slice(5)}`)));
    if(missing.length)fail(412,`Shopify 安装缺少所需权限：${missing.join(', ')}。请发布并批准相应权限后重试`);
  }
  async connectClientCredentials(storeId){
    if(this.config.shopifyAuthMode!=='client_credentials')fail(412,'当前应用未启用 Shopify 组织授权方式');
    const s=this.config.stores.find(store=>store.id===storeId);
    if(!s?.domain)fail(412,'请先配置店铺域名');
    this.credentials(s.domain);
    const token=await this.tokenRequest(s.domain,{grant_type:'client_credentials'});
    this.verifyGrantedScopes(token.scope);
    // Check the authorized installation before persisting anything. A token
    // acquired for a different shop must never make this tenant "connected".
    const response=await this.fetch(`https://${s.domain}/admin/api/${this.config.shopifyApiVersion}/graphql.json`,{method:'POST',headers:{'Content-Type':'application/json','X-Shopify-Access-Token':token.access_token},body:JSON.stringify({query:'query CommerceSuiteInstallation{shop{id myshopifyDomain currencyCode} currentAppInstallation{id accessScopes{handle}}}'}),signal:AbortSignal.timeout(20000)});
    if(!response.ok)fail([401,403].includes(response.status)?412:502,'无法验证 Shopify 店铺安装授权，未保存此凭据');
    let result;try{result=await response.json();}catch{fail(502,'Shopify 安装验证响应格式无效，未保存此凭据');}
    const installation=result?.data?.currentAppInstallation,shop=result?.data?.shop;
    if(result.errors?.length||!installation?.id||!shop?.myshopifyDomain)fail(412,'Shopify App 安装状态尚未验证，未保存此凭据');
    if(shop.myshopifyDomain.toLowerCase()!==s.domain)fail(403,'Shopify 授权店铺与当前店铺不一致');
    if(shop.currencyCode!==s.currency)fail(412,'Shopify 店铺币种与当前配置不一致，请核对后重试');
    if(!Array.isArray(installation.accessScopes)||installation.accessScopes.some(scope=>typeof scope?.handle!=='string'))fail(412,'无法验证 Shopify 安装权限，未保存此凭据');
    this.verifyGrantedScopes(installation.accessScopes.map(scope=>scope.handle).join(','));
    const prior=await this.store.installation(storeId);
    await this.store.saveInstallation(storeId,seal(token,this.config.encryptionKey),prior?.carrier_token||randomBytes(32).toString('base64url'));
    await this.store.audit(storeId,'shopify.connected',{strategy:'client_credentials'});
    const jobId=await this.store.enqueue(storeId,'sync',{resource:'products'},`initial-sync:${storeId}:${Date.now()}`);
    return {connected:true,jobId};
  }
  async callback(req,url){const shop=url.searchParams.get('shop'),s=this.findShop(shop);if(!s)fail(403,'Shop not allowed');const credential=this.credentials(shop);if(!verifyOAuthHmac(url.searchParams,credential.apiSecret))fail(401,'OAuth signature invalid');const timestamp=Number(url.searchParams.get('timestamp'));if(!timestamp||Math.abs(Date.now()/1000-timestamp)>600)fail(401,'OAuth callback expired');const cookie=verifyToken(cookies(req).cs_oauth,this.config.authSecret),state=url.searchParams.get('state');if(cookie.storeId!==s.id||!safeEqual(cookie.state,state)||!await this.store.consumeNonce(createHash('sha256').update(state).digest('hex'),s.id))fail(401,'OAuth state invalid');const code=url.searchParams.get('code');if(!code)fail(400,'Missing authorization code');const token=await this.tokenRequest(shop,{code,expiring:1});const prior=await this.store.installation(s.id);await this.store.saveInstallation(s.id,seal(token,this.config.encryptionKey),prior?.carrier_token||randomBytes(32).toString('base64url'));await this.store.audit(s.id,'shopify.connected');await this.store.enqueue(s.id,'sync',{resource:'products'},`initial-sync:${s.id}:${Date.now()}`);return s;}
  async accessToken(storeId){if(this.config.mode==='demo')fail(412,'演示模式不会调用真实 Shopify');const s=this.config.stores.find(s=>s.id===storeId);if(!s)fail(404,'Store not found');return this.store.transaction(async client=>{const row=(await client.query('SELECT * FROM installations WHERE shop_id=$1 FOR UPDATE',[storeId])).rows[0];if(!row?.active||!row.token_cipher)fail(412,'请先完成 Shopify 店铺授权');const token=unseal(row.token_cipher,this.config.encryptionKey);if(token.expiresAt>Date.now()+60000)return token.access_token;let refreshed;if(token.strategy==='client_credentials'){refreshed=await this.tokenRequest(s.domain,{grant_type:'client_credentials'});this.verifyGrantedScopes(refreshed.scope);}else{if(!token.refresh_token||token.refreshExpiresAt<Date.now())fail(412,'Shopify 授权已到期，请重新连接');refreshed=await this.tokenRequest(s.domain,{grant_type:'refresh_token',refresh_token:token.refresh_token});}await client.query('UPDATE installations SET token_cipher=$2,updated_at=now() WHERE shop_id=$1',[storeId,seal(refreshed,this.config.encryptionKey)]);return refreshed.access_token;});}
  async graphql(storeId,query,variables={}){const s=this.config.stores.find(x=>x.id===storeId);const token=await this.accessToken(storeId);for(let attempt=0;attempt<3;attempt++){const response=await this.fetch(`https://${s.domain}/admin/api/${this.config.shopifyApiVersion}/graphql.json`,{method:'POST',headers:{'Content-Type':'application/json','X-Shopify-Access-Token':token},body:JSON.stringify({query,variables}),signal:AbortSignal.timeout(20000)});if(response.status===429&&attempt<2){await new Promise(r=>setTimeout(r,Math.min(5000,1000*Number(response.headers.get('retry-after')||1))));continue;}if(!response.ok)fail(response.status===401?412:502,'Shopify API 请求失败');const payload=await response.json();if(payload.errors?.length)fail(502,`Shopify API: ${String(payload.errors[0].message).slice(0,180)}`);const mutation=Object.values(payload.data||{}).find(v=>v?.userErrors?.length);if(mutation)fail(422,mutation.userErrors.map(x=>x.message).join('; ').slice(0,200));return payload.data;}fail(503,'Shopify 暂时限流');}
  async flowTriggerReceive(storeId,handle,payload){
    // Flow does not expose an idempotency key. Unlike read queries, this
    // mutation must never be automatically retried after an uncertain response.
    const s=this.config.stores.find(value=>value.id===storeId);
    if(!s)fail(404,'Store not found');
    if(!/^[a-z][a-z0-9-]{2,100}$/.test(handle||'')||!payload||typeof payload!=='object'||Array.isArray(payload)||Buffer.byteLength(JSON.stringify(payload),'utf8')>=50000)fail(400,'Invalid Shopify Flow event configuration');
    const token=await this.accessToken(storeId);
    const error=(code,message,status=502)=>Object.assign(new Error(message),{code,status});
    let response;
    try{response=await this.fetch(`https://${s.domain}/admin/api/${this.config.shopifyApiVersion}/graphql.json`,{method:'POST',headers:{'Content-Type':'application/json','X-Shopify-Access-Token':token},body:JSON.stringify({query:'mutation CommerceSuiteTrigger($handle:String,$payload:JSON){flowTriggerReceive(handle:$handle,payload:$payload){userErrors{field message}}}',variables:{handle,payload}}),signal:AbortSignal.timeout(20000)});}
    catch{throw error('FLOW_DELIVERY_UNCERTAIN','Shopify Flow acceptance is uncertain; review the workflow run before retrying');}
    if(!response.ok)throw error([400,401,403,404,422,429].includes(response.status)?'FLOW_REJECTED':'FLOW_DELIVERY_UNCERTAIN',`Shopify Flow did not confirm event acceptance (${response.status}); review before retrying`,response.status===429?503:502);
    let result;try{result=await response.json();}catch{throw error('FLOW_DELIVERY_UNCERTAIN','Shopify Flow returned an unreadable response; review the workflow run before retrying');}
    if(result.errors?.length){const rejected=result.errors.every(value=>['THROTTLED','ACCESS_DENIED','GRAPHQL_VALIDATION_FAILED'].includes(value?.extensions?.code));throw error(rejected?'FLOW_REJECTED':'FLOW_DELIVERY_UNCERTAIN',rejected?'Shopify Flow rejected this event; check the published trigger and workflow configuration':'Shopify Flow acceptance is uncertain; review the workflow run before retrying',rejected?422:502);}
    const received=result.data?.flowTriggerReceive;
    if(!received||!Array.isArray(received.userErrors))throw error('FLOW_DELIVERY_UNCERTAIN','Shopify Flow acceptance is uncertain; review the workflow run before retrying');
    if(received.userErrors.length)throw error('FLOW_REJECTED','Shopify Flow rejected this event; check the published trigger and workflow configuration',422);
    return {accepted:true};
  }
  async registerCarrier(storeId){
    const s=this.config.stores.find(x=>x.id===storeId),installation=await this.store.installation(storeId);
    if(!installation?.carrier_token)fail(412,'请先连接店铺');
    const callbackUrl=`${this.config.appUrl}/callbacks/shipping/${storeId}/${installation.carrier_token}`;
    const prior=await this.store.get(storeId,'carrier-service');
    const update=!!prior?.id,mutation=update?'carrierServiceUpdate':'carrierServiceCreate';
    const result=await this.graphql(storeId,update?'mutation UpdateCarrier($input:DeliveryCarrierServiceUpdateInput!){carrierServiceUpdate(input:$input){carrierService{id name active} userErrors{field message}}}':'mutation CreateCarrier($input:DeliveryCarrierServiceCreateInput!){carrierServiceCreate(input:$input){carrierService{id name active} userErrors{field message}}}',{input:{...(update?{id:prior.id}:{}),name:'Commerce Suite Shipping',callbackUrl,active:true,supportsServiceDiscovery:true}});
    const carrier=result[mutation].carrierService;
    await this.store.set(storeId,'carrier-service',{id:carrier.id});return carrier;
  }
  // Bound nested connection fan-out below Shopify's 1000-point query ceiling.
  // Product pagination remains durable; variant/location truncation stays explicit.
  async syncProducts(storeId,cursor=null){const data=await this.graphql(storeId,`query Catalog($after:String){products(first:1,after:$after){nodes{id title handle status featuredImage{url} variants(first:10){nodes{id title sku price inventoryQuantity inventoryPolicy inventoryItem{id tracked measurement{weight{value unit}} inventoryLevels(first:20){nodes{isActive location{id isActive fulfillsOnlineOrders} quantities(names:["available"]){name quantity}}pageInfo{hasNextPage}}}} pageInfo{hasNextPage}}}pageInfo{hasNextPage endCursor}}}`,{after:cursor});const s=this.config.stores.find(x=>x.id===storeId);for(const product of data.products.nodes){for(const variant of product.variants.nodes){const measurement=variant.inventoryItem.measurement?.weight;const factors={GRAMS:1,KILOGRAMS:1000,OUNCES:28.349523125,POUNDS:453.59237};const priceMinor=decimalMinor(variant.price);const levels=variant.inventoryItem.inventoryLevels.nodes.map(level=>({...level,available:level.quantities.find(q=>q.name==='available')?.quantity??0}));await this.store.upsert('products',storeId,variant.id,{id:variant.id,variantId:variant.id,productId:product.id,name:product.title,title:product.title,variantTitle:variant.title,sku:variant.sku,priceMinor,currency:s.currency,inventoryQuantity:variant.inventoryQuantity,inventoryPolicy:variant.inventoryPolicy,inventoryItemId:variant.inventoryItem.id,tracked:variant.inventoryItem.tracked,grams:measurement?Math.round(measurement.value*(factors[measurement.unit]||0)):null,image:product.featuredImage?.url,handle:product.handle,status:product.status,published:false,inventoryLevels:levels,inventoryLevelsTruncated:variant.inventoryItem.inventoryLevels.pageInfo?.hasNextPage===true,variantsTruncated:product.variants.pageInfo.hasNextPage});}}await this.store.set(storeId,'last-sync',{at:new Date().toISOString(),complete:!data.products.pageInfo.hasNextPage,variantsRequireReview:data.products.nodes.some(p=>p.variants.pageInfo.hasNextPage)});if(data.products.pageInfo.hasNextPage)await this.store.enqueue(storeId,'sync',{resource:'products',cursor:data.products.pageInfo.endCursor},`catalog:${storeId}:${data.products.pageInfo.endCursor}:${Date.now()}`);return data.products.nodes.length;}
  async contextualAvailability(storeId,variantId,country){
    const s=this.config.stores.find(value=>value.id===storeId);if(!s)fail(404,'Store not found');
    const c=this.credentials(s.domain);
    if(!/^gid:\/\/shopify\/ProductVariant\/[1-9]\d*$/.test(variantId||'')||!/^[A-Z]{2}$/.test(country||''))fail(400,'Invalid variant or country for storefront availability');
    // Published product availability supports Shopify's tokenless Storefront
    // API. A configured private Storefront token remains optional; Admin API
    // credentials must never be sent to the storefront endpoint.
    const response=await this.fetch(`https://${s.domain}/api/${this.config.shopifyApiVersion}/graphql.json`,{method:'POST',headers:{'Content-Type':'application/json',...(c.storefrontToken?{'Shopify-Storefront-Private-Token':c.storefrontToken}:{})},body:JSON.stringify({query:'query Available($id:ID!,$country:CountryCode!) @inContext(country:$country){node(id:$id){... on ProductVariant{id availableForSale price{amount currencyCode} product{id title handle}}}}',variables:{id:variantId,country}}),signal:AbortSignal.timeout(15000)});
    if(!response.ok)fail(502,'无法核验商品在此市场的可售状态');
    const data=await response.json();if(data.errors?.length)fail(502,'Storefront API 市场校验失败');
    const variant=data.data?.node;if(variant&&variant.id!==variantId)fail(502,'Storefront API returned a different product variant');
    return variant;
  }
}
export function decimalMinor(value){const text=String(value);if(!/^\d+(\.\d{1,2})?$/.test(text))fail(400,'金额必须为最多两位小数的非负数');const [whole,fraction='']=text.split('.');const result=Number(BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0')));if(!Number.isSafeInteger(result))fail(400,'金额超出范围');return result;}
