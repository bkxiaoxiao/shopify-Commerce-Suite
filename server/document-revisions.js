import {fail} from './security.js';

const projection=`SELECT d.shop_id,d.id,d.source_key,d.created_at,COALESCE(r.snapshot,d.snapshot) AS snapshot,COALESCE(r.version,0) AS version,r.created_at AS regenerated_at FROM documents d LEFT JOIN LATERAL (SELECT snapshot,version,created_at FROM document_revisions WHERE shop_id=d.shop_id AND document_id=d.id ORDER BY version DESC LIMIT 1) r ON true`;

export async function activeDocument(store,shop,id){return (await store.pool.query(`${projection} WHERE d.shop_id=$1 AND d.id=$2`,[shop,id])).rows[0]??null;}
export async function activeDocuments(store,shop){return (await store.pool.query(`${projection} WHERE d.shop_id=$1 ORDER BY d.created_at DESC LIMIT 1000`,[shop])).rows;}
export async function documentVersion(store,shop,id,version){
  if(!Number.isSafeInteger(version)||version<0||version>2147483647)fail(400,'Invalid document version');
  if(version===0){const row=await store.document(shop,id);return row?{...row,version:0,regenerated_at:null}:null;}
  return (await store.pool.query('SELECT d.shop_id,d.id,d.source_key,d.created_at,r.snapshot,r.version,r.created_at AS regenerated_at FROM documents d JOIN document_revisions r ON r.shop_id=d.shop_id AND r.document_id=d.id WHERE d.shop_id=$1 AND d.id=$2 AND r.version=$3',[shop,id,version])).rows[0]??null;
}
export async function regenerationRequest(store,shop,id,key){return (await store.pool.query('SELECT version,request_hash FROM document_revisions WHERE shop_id=$1 AND document_id=$2 AND request_key=$3',[shop,id,key])).rows[0]??null;}

/** Append a reviewed version without editing the issued source or numbering. */
export async function saveDocumentRevision(store,shop,id,{requestKey,requestHash,expectedDocumentVersion,expectedSettingsRevision,snapshot}){
  return store.transaction(async client=>{
    const original=(await client.query('SELECT * FROM documents WHERE shop_id=$1 AND id=$2 FOR UPDATE',[shop,id])).rows[0];
    if(!original)fail(404,'Document not found');
    const replay=(await client.query('SELECT * FROM document_revisions WHERE shop_id=$1 AND document_id=$2 AND request_key=$3',[shop,id,requestKey])).rows[0];
    if(replay){
      if(replay.request_hash!==requestHash)fail(412,'This regeneration request was already used for different inputs');
      return {document:{...original,snapshot:replay.snapshot,version:replay.version,regenerated_at:replay.created_at},reused:true};
    }
    const latest=(await client.query('SELECT version FROM document_revisions WHERE shop_id=$1 AND document_id=$2 ORDER BY version DESC LIMIT 1',[shop,id])).rows[0];
    if((latest?.version??0)!==expectedDocumentVersion)fail(409,'Invoice changed since preview. Refresh and review it again.');
    if(expectedDocumentVersion>=2147483647)fail(409,'Invoice version range is exhausted');
    const settings=(await client.query('SELECT revision FROM app_state WHERE shop_id=$1 AND key=$2 FOR SHARE',[shop,`commerce-documents-${shop}`])).rows[0];
    if((settings?.revision??0)!==expectedSettingsRevision)fail(409,'Invoice settings changed since preview. Refresh and review it again.');
    const before=original.snapshot;
    if(before.type!=='invoice'||snapshot.type!==before.type||snapshot.number!==before.number||snapshot.issuedAt!==before.issuedAt||snapshot.orderId!==before.orderId||snapshot.currency!==before.currency)fail(422,'Regeneration must preserve the invoice identity, number, currency and issue date');
    const version=expectedDocumentVersion+1;
    const row=(await client.query('INSERT INTO document_revisions(shop_id,document_id,version,snapshot,request_key,request_hash) VALUES($1,$2,$3,$4,$5,$6) RETURNING created_at',[shop,id,version,JSON.stringify(snapshot),requestKey,requestHash])).rows[0];
    return {document:{...original,snapshot,version,regenerated_at:row.created_at},reused:false};
  });
}
