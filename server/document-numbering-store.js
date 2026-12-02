import {randomUUID} from 'node:crypto';
import {fail} from './security.js';
import {DOCUMENT_TYPES,NUMBERING_KEY,MAX_DOCUMENT_COUNTER,validateNumberingSettings,numberingYear,documentNumberStem,documentNumberSeries,formatDocumentNumber,assertDistinctNumberingFormats} from './domain/document-numbering.js';

async function lock(client,shop){
  await client.query('INSERT INTO document_numbering_locks(shop_id) VALUES($1) ON CONFLICT DO NOTHING',[shop]);
  await client.query('SELECT shop_id FROM document_numbering_locks WHERE shop_id=$1 FOR UPDATE',[shop]);
}
// Records exact historical numbers without editing their snapshots or sequence.
async function registerExisting(client,shop){
  await client.query("INSERT INTO document_number_reservations(shop_id,number,doc_type,document_id,created_at) SELECT shop_id,snapshot->>'number',snapshot->>'type',id,created_at FROM documents WHERE shop_id=$1 AND jsonb_typeof(snapshot->'number')='string' AND snapshot->>'number'<>'' ON CONFLICT(shop_id,number) DO NOTHING",[shop]);
}
async function read(client,shop){
  const row=(await client.query('SELECT value,revision FROM app_state WHERE shop_id=$1 AND key=$2',[shop,NUMBERING_KEY])).rows[0];
  const settings=validateNumberingSettings(row?.value??{});
  const sequences=(await client.query('SELECT series,counter FROM document_sequences WHERE shop_id=$1',[shop])).rows;
  const reservations=(await client.query('SELECT number,doc_type,series,counter,document_id,created_at FROM document_number_reservations WHERE shop_id=$1',[shop])).rows;
  // A read-only preview also sees records created by a previous app version.
  const historical=(await client.query("SELECT snapshot->>'number' AS number,snapshot->>'type' AS doc_type,id AS document_id,created_at FROM documents WHERE shop_id=$1 AND jsonb_typeof(snapshot->'number')='string' AND snapshot->>'number'<>''",[shop])).rows;
  const numbers=new Map(reservations.map(value=>[value.number,value]));
  for(const value of historical)if(!numbers.has(value.number))numbers.set(value.number,value);
  return {revision:row?.revision??0,settings,sequences,numbers:[...numbers.values()]};
}
function typeStatus(type,settings,data,at){
  const config=settings[type],series=documentNumberSeries(type,config,at),stem=documentNumberStem(config,at);
  let high=0;
  for(const value of data.sequences){
    if(value.series===series||(!config.resetYearly&&value.series.startsWith(`${type}-`)))high=Math.max(high,Number(value.counter));
  }
  const own=data.numbers.filter(value=>value.doc_type===type);
  for(const value of data.numbers){
    // Conservatively reserve the entire historical range in this rendered
    // namespace, including numbers used by a different document type.
    if(value.number?.startsWith(stem)){
      const suffix=value.number.slice(stem.length);
      if(/^\d+$/.test(suffix))high=Math.max(high,Number(BigInt(suffix)>BigInt(MAX_DOCUMENT_COUNTER)?MAX_DOCUMENT_COUNTER:BigInt(suffix)));
    }
    if(value.doc_type===type&&(value.series===series||(!config.resetYearly&&value.counter!=null)||(config.resetYearly&&value.counter!=null&&numberingYear(value.created_at)===numberingYear(at))))high=Math.max(high,Number(value.counter??0));
  }
  const minimumStartNumber=high+1,nextNumber=Math.max(config.startNumber,minimumStartNumber),exhausted=nextNumber>MAX_DOCUMENT_COUNTER;
  const last=own.toSorted((a,b)=>String(b.created_at?.toISOString?.()??b.created_at).localeCompare(String(a.created_at?.toISOString?.()??a.created_at))||Number(b.counter??0)-Number(a.counter??0))[0];
  return {series,previewNumber:exhausted?null:formatDocumentNumber(type,config,nextNumber,at),nextNumber:exhausted?null:nextNumber,minimumStartNumber,lastNumber:last?.number??null,usedCount:own.length,exhausted};
}
function status(data,settings,at){
  assertDistinctNumberingFormats(settings,at);
  return {revision:data.revision,settings,types:Object.fromEntries(DOCUMENT_TYPES.map(type=>[type,typeStatus(type,settings,data,at)]))};
}

export async function documentNumberingStatus(store,shop,{settings,at=store.now()}={}){
  return store.transaction(async client=>{const data=await read(client,shop);return status(data,settings===undefined?data.settings:validateNumberingSettings(settings),at);});
}
export async function saveDocumentNumbering(store,shop,input,revision){
  if(!Number.isInteger(revision)||revision<0)fail(400,'Invalid numbering revision.');
  const settings=validateNumberingSettings(input),at=store.now();
  return store.transaction(async client=>{
    await lock(client,shop);await registerExisting(client,shop);
    const data=await read(client,shop);
    if(data.revision!==revision)fail(409,'Numbering settings changed. Refresh and try again.');
    const proposed=status(data,settings,at);
    for(const type of DOCUMENT_TYPES){
      if(settings[type].startNumber!==data.settings[type].startNumber&&settings[type].startNumber<proposed.types[type].minimumStartNumber)fail(409,'Starting number is below the used numbering range.');
      if(proposed.types[type].exhausted)fail(409,'Document numbering range is exhausted.');
    }
    await client.query('INSERT INTO app_state(shop_id,key,value,revision) VALUES($1,$2,$3,1) ON CONFLICT(shop_id,key) DO UPDATE SET value=EXCLUDED.value,revision=app_state.revision+1,updated_at=now()',[shop,NUMBERING_KEY,JSON.stringify(settings)]);
    return {...proposed,revision:revision+1};
  });
}
export async function createNumberedDocument(store,shop,sourceKey,type,builder){
  if(!DOCUMENT_TYPES.includes(type))fail(400,'Invalid document type.');
  return store.transaction(async client=>{
    await lock(client,shop);
    const existing=(await client.query('SELECT * FROM documents WHERE shop_id=$1 AND source_key=$2',[shop,sourceKey])).rows[0];
    if(existing)return existing;
    await registerExisting(client,shop);
    const at=store.now(),data=await read(client,shop),next=status(data,data.settings,at).types[type];
    if(next.exhausted)fail(409,'Document numbering range is exhausted.');
    const snapshot=builder(next.previewNumber);
    if(!snapshot||typeof snapshot!=='object'||snapshot.number!==next.previewNumber||snapshot.type!==type)fail(422,'Document snapshot must preserve its allocated number and type.');
    const id=randomUUID();
    await client.query('INSERT INTO document_number_reservations(shop_id,number,doc_type,series,counter,document_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)',[shop,next.previewNumber,type,next.series,next.nextNumber,id,at]);
    await client.query('INSERT INTO document_sequences(shop_id,series,counter) VALUES($1,$2,$3) ON CONFLICT(shop_id,series) DO UPDATE SET counter=GREATEST(document_sequences.counter,EXCLUDED.counter)',[shop,next.series,next.nextNumber]);
    return (await client.query('INSERT INTO documents(shop_id,id,source_key,snapshot) VALUES($1,$2,$3,$4) RETURNING *',[shop,id,sourceKey,JSON.stringify(snapshot)])).rows[0];
  });
}
