import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {fail} from './security.js';
import {documentNumberingStatus,saveDocumentNumbering,createNumberedDocument} from './document-numbering-store.js';
import {activeDocument,activeDocuments,documentVersion,regenerationRequest,saveDocumentRevision} from './document-revisions.js';

export class Store {
  constructor(pool,{now=()=>new Date()}={}){this.pool=pool;this.now=now;}
  async init({skipLock=false}={}){const sql=await readFile(new URL('./schema.sql',import.meta.url),'utf8');await this.transaction(async c=>{if(!skipLock)await c.query('SELECT pg_advisory_xact_lock(81523741)');await c.query(sql);});}
  async transaction(fn){const client=await this.pool.connect();try{await client.query('BEGIN');const result=await fn(client);await client.query('COMMIT');return result;}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}
  async ready(){await this.pool.query('SELECT 1 FROM app_state LIMIT 1');}
  async close(){await this.pool.end();}
  async state(shop){const {rows}=await this.pool.query('SELECT key,value,revision FROM app_state WHERE shop_id=$1',[shop]);return Object.fromEntries(rows.map(r=>[r.key,{value:r.value,revision:r.revision}]));}
  async get(shop,key,fallback=null){const {rows}=await this.pool.query('SELECT value FROM app_state WHERE shop_id=$1 AND key=$2',[shop,key]);return rows[0]?.value??fallback;}
  async put(shop,key,value,revision){if(!Number.isInteger(revision)||revision<0)fail(400,'Invalid revision');const {rows}=revision===0?await this.pool.query('INSERT INTO app_state(shop_id,key,value,revision) VALUES($1,$2,$3,1) ON CONFLICT DO NOTHING RETURNING revision',[shop,key,JSON.stringify(value)]):await this.pool.query('UPDATE app_state SET value=$3,revision=revision+1,updated_at=now() WHERE shop_id=$1 AND key=$2 AND revision=$4 RETURNING revision',[shop,key,JSON.stringify(value),revision]);if(!rows.length)fail(409,'此配置已被其他页面更新，请刷新后重试');return rows[0].revision;}
  async set(shop,key,value){await this.pool.query('INSERT INTO app_state(shop_id,key,value) VALUES($1,$2,$3) ON CONFLICT(shop_id,key) DO UPDATE SET value=EXCLUDED.value,revision=app_state.revision+1,updated_at=now()',[shop,key,JSON.stringify(value)]);}
  async installation(shop){return(await this.pool.query('SELECT * FROM installations WHERE shop_id=$1',[shop])).rows[0]||null;}
  async saveInstallation(shop,cipher,carrierToken){await this.pool.query('INSERT INTO installations(shop_id,token_cipher,carrier_token) VALUES($1,$2,$3) ON CONFLICT(shop_id) DO UPDATE SET token_cipher=$2,carrier_token=COALESCE($3,installations.carrier_token),active=true,updated_at=now()',[shop,cipher,carrierToken||null]);}
  async nonce(hash,shop,expires){await this.pool.query('INSERT INTO oauth_nonces(hash,shop_id,expires_at) VALUES($1,$2,$3)',[hash,shop,expires]);}
  async consumeNonce(hash,shop){return (await this.pool.query('DELETE FROM oauth_nonces WHERE hash=$1 AND shop_id=$2 AND expires_at>now() RETURNING hash',[hash,shop])).rows.length>0;}
  async throttle(key,max=20){const {rows}=await this.pool.query("INSERT INTO auth_attempts(key,attempts,expires_at) VALUES($1,1,now()+interval '15 minutes') ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN auth_attempts.expires_at<now() THEN 1 ELSE auth_attempts.attempts+1 END,expires_at=CASE WHEN auth_attempts.expires_at<now() THEN now()+interval '15 minutes' ELSE auth_attempts.expires_at END RETURNING attempts",[key]);return rows[0].attempts<=max;}
  async list(table,shop){if(!['products','orders','documents','subscriptions','jobs'].includes(table))throw new Error('Invalid table');if(table==='documents')return activeDocuments(this,shop);return(await this.pool.query(`SELECT * FROM ${table} WHERE shop_id=$1 ORDER BY id DESC LIMIT 1000`,[shop])).rows;}
  async upsert(table,shop,id,data){if(!['products','orders'].includes(table))throw new Error('Invalid table');await this.pool.query(`INSERT INTO ${table}(shop_id,id,data) VALUES($1,$2,$3) ON CONFLICT(shop_id,id) DO UPDATE SET data=$3,updated_at=now()`,[shop,id,JSON.stringify(data)]);}
  async enqueue(shop,kind,payload,id=randomUUID(),client=this.pool){await client.query('INSERT INTO jobs(id,shop_id,kind,payload) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING',[id,shop,kind,JSON.stringify(payload)]);return id;}
  async receipt(shop,id,topic,payload){return this.transaction(async client=>{const result=await client.query('INSERT INTO webhook_receipts(shop_id,event_id,topic) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING event_id',[shop,id,topic]);if(!result.rows.length)return false;if(topic==='app/uninstalled'){await client.query("DELETE FROM app_state WHERE shop_id=$1 AND key='carrier-service'",[shop]);await client.query('UPDATE installations SET active=false,token_cipher=NULL,carrier_token=NULL,updated_at=now() WHERE shop_id=$1',[shop]);await client.query("UPDATE jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE shop_id=$1 AND status IN('pending','running') AND kind<>'webhook'",[shop]);}if(topic==='customers/redact'&&typeof payload?.customer?.email==='string'){const email=payload.customer.email.trim().toLowerCase();await client.query("UPDATE subscriptions SET active=false,data=data || jsonb_build_object('suppressed',true,'status','privacy_pending') WHERE shop_id=$1 AND lower(email)=$2",[shop,email]);await client.query("UPDATE jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE shop_id=$1 AND kind='document-email' AND lower(payload->>'to')=$2 AND status IN('pending','running')",[shop,email]);}await this.enqueue(shop,'webhook',{topic,data:payload},`webhook:${shop}:${id}`,client);return true;});}
  async documentNumberingStatus(shop,options){return documentNumberingStatus(this,shop,options);}
  async saveDocumentNumbering(shop,settings,revision){return saveDocumentNumbering(this,shop,settings,revision);}
  async createDocument(shop,sourceKey,type,builder){return createNumberedDocument(this,shop,sourceKey,type,builder);}
  async document(shop,id){return (await this.pool.query('SELECT * FROM documents WHERE shop_id=$1 AND id=$2',[shop,id])).rows[0]||null;}
  async activeDocument(shop,id){return activeDocument(this,shop,id);}
  async documentVersion(shop,id,version){return documentVersion(this,shop,id,version);}
  async regenerationRequest(shop,id,key){return regenerationRequest(this,shop,id,key);}
  async saveDocumentRevision(shop,id,input){return saveDocumentRevision(this,shop,id,input);}
  async subscribe(shop,subscription){const id=randomUUID(),data={...subscription,id,status:'active',suppressed:false,unsubscribedAt:null,lastNotifiedCycleId:null,createdAt:new Date().toISOString()};return(await this.pool.query("INSERT INTO subscriptions(shop_id,id,email,variant_id,market,data) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(shop_id,email,variant_id,market) DO UPDATE SET active=true,data=(subscriptions.data || EXCLUDED.data) || jsonb_build_object('id',subscriptions.id,'createdAt',subscriptions.data->'createdAt') RETURNING *",[shop,id,subscription.email,subscription.variantId,subscription.market,JSON.stringify(data)])).rows[0];}
  async subscription(shop,id){return(await this.pool.query('SELECT * FROM subscriptions WHERE shop_id=$1 AND id=$2',[shop,id])).rows[0]||null;}
  async unsubscribe(shop,id){await this.pool.query("UPDATE subscriptions SET active=false,data=data || jsonb_build_object('status','unsubscribed','unsubscribedAt',now()) WHERE shop_id=$1 AND id=$2",[shop,id]);}
  async claim(limit=5,{orderHistoryOnly=false}={}){await this.pool.query("UPDATE jobs SET status='failed',last_error='Worker lease expired after final attempt',lease_token=NULL,lease_until=NULL WHERE status='running' AND attempts>=5 AND lease_until<now()");const token=randomUUID(),filter=orderHistoryOnly?" AND kind='sync' AND payload->>'resource'='orders' AND payload->>'scope' IN('all','year')":'';const {rows}=await this.pool.query(`UPDATE jobs SET status='running',attempts=attempts+1,lease_token=$2,lease_until=now()+interval '3 minutes' WHERE id IN(SELECT id FROM jobs WHERE ((status='pending' AND run_at<=now()) OR (status='running' AND lease_until<now())) AND attempts<5${filter} ORDER BY run_at FOR UPDATE SKIP LOCKED LIMIT $1) RETURNING *`,[limit,token]);return rows;}
  async finish(job,error){if(error){await this.pool.query("UPDATE jobs SET status=CASE WHEN attempts>=5 THEN 'failed' ELSE 'pending' END,last_error=$3,run_at=now()+($4 * interval '1 second'),lease_until=NULL,lease_token=NULL WHERE id=$1 AND lease_token=$2 AND status='running'",[job.id,job.lease_token,String(error.message||error).slice(0,300),Math.min(3600,30*2**job.attempts)]);}else await this.pool.query("UPDATE jobs SET status='done',finished_at=now(),lease_until=NULL,lease_token=NULL,last_error=NULL WHERE id=$1 AND lease_token=$2 AND status='running'",[job.id,job.lease_token]);}
  async audit(shop,action,metadata={}){await this.pool.query('INSERT INTO audit_log(shop_id,action,metadata) VALUES($1,$2,$3)',[shop,action,JSON.stringify(metadata)]);}
}

export async function createStore(config){
  if(config.databaseUrl){const {Pool}=await import('pg');return new Store(new Pool({connectionString:config.databaseUrl,max:5,connectionTimeoutMillis:10000,idleTimeoutMillis:10000,query_timeout:15000}));}
  if(config.production)throw new Error('Production requires PostgreSQL');
  const {PGlite}=await import('@electric-sql/pglite');const db=new PGlite();
  let gate=Promise.resolve();
  async function acquire(){const prior=gate;let release;gate=new Promise(resolve=>{release=resolve;});await prior;return release;}
  const rawQuery=async(sql,params)=>{if(!params&&sql.includes(';')){await db.exec(sql);return{rows:[]};}return db.query(sql,params);};
  const query=async(sql,params)=>{const release=await acquire();try{return await rawQuery(sql,params);}finally{release();}};
  const store=new Store({query,connect:async()=>{const release=await acquire();return{query:rawQuery,release};},end:async()=>{await gate;await db.close();}});
  store.demoPglite=true;return store;
}
