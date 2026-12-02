import test from 'node:test';
import assert from 'node:assert/strict';
import {createStore} from '../server/store.js';
import {validateNumberingSettings,formatDocumentNumber,MAX_DOCUMENT_COUNTER} from '../server/domain/document-numbering.js';

const invoice=number=>({type:'invoice',number,currency:'EUR',totalMinor:11900,customer:{name:'Example customer'}});
async function fixture(t){const store=await createStore({production:false});await store.init({skipLock:true});store.now=()=>new Date('2026-12-02T12:00:00Z');t.after(()=>store.close());return store;}
const rf=(input={})=>validateNumberingSettings({invoice:{prefix:'RF',includeYear:false,padding:4,startNumber:7,resetYearly:false,separator:'',...input}});
const count=async(store,table)=>Number((await store.pool.query(`SELECT count(*) AS count FROM ${table}`)).rows[0].count);

test('numbering validation keeps legacy defaults and rejects unsafe or ambiguous options',()=>{
  const settings=validateNumberingSettings();
  assert.equal(formatDocumentNumber('invoice',settings.invoice,1,new Date('2026-12-31T23:00:00Z')),'INV-2026-000001');
  assert.equal(formatDocumentNumber('invoice',rf().invoice,7),'RF0007');
  for(const value of [null,[],{other:{}},{invoice:null},{invoice:[]},{invoice:{unknown:true}},{invoice:{prefix:'<script>'}},{invoice:{prefix:'A\nB'}},{invoice:{padding:0}},{invoice:{padding:1.5}},{invoice:{startNumber:0}},{invoice:{startNumber:MAX_DOCUMENT_COUNTER+1}},{invoice:{includeYear:'true'}},{invoice:{includeYear:false,resetYearly:true}},{invoice:{separator:'/'}}])assert.throws(()=>validateNumberingSettings(value),error=>error.status===400);
  for(const prefix of ['QUO','quote','QUO-order','PREVIEW','preview-demo'])assert.throws(()=>validateNumberingSettings({invoice:{prefix}}),error=>error.status===400);
  for(const type of ['credit','quote'])assert.throws(()=>validateNumberingSettings({[type]:{prefix:'PREVIEW'}}),error=>error.status===400);
  assert.equal(validateNumberingSettings({invoice:{prefix:'QUOTA'},quote:{prefix:'QUOTE'}}).quote.prefix,'QUOTE');
});

test('preview and saving a starting number never create invoices or consume sequence values',async t=>{
  const store=await fixture(t),initial=await store.documentNumberingStatus('de');
  assert.equal(initial.revision,0);assert.equal(initial.types.invoice.previewNumber,'INV-2026-000001');assert.equal(initial.types.invoice.usedCount,0);
  const saved=await store.saveDocumentNumbering('de',rf(),0);
  assert.equal(saved.revision,1);assert.equal(saved.types.invoice.previewNumber,'RF0007');assert.equal(saved.types.invoice.nextNumber,7);
  assert.equal(await count(store,'documents'),0);assert.equal(await count(store,'document_sequences'),0);assert.equal(await count(store,'document_number_reservations'),0);
  await assert.rejects(store.saveDocumentNumbering('de',rf(),0),error=>error.status===409&&error.message==='Numbering settings changed. Refresh and try again.');
  assert.equal((await store.documentNumberingStatus('other')).revision,0);
});

test('concurrent allocation and source-key replay stay atomic with custom starts and failed builders',async t=>{
  const store=await fixture(t);await store.saveDocumentNumbering('de',rf(),0);
  const docs=await Promise.all(Array.from({length:8},(_,index)=>store.createDocument('de',`source:${index}`,'invoice',invoice)));
  assert.equal(new Set(docs.map(row=>row.snapshot.number)).size,8);
  assert.deepEqual(docs.map(row=>row.snapshot.number).sort(),Array.from({length:8},(_,index)=>`RF${String(index+7).padStart(4,'0')}`));
  let builds=0;const duplicate=await Promise.all(Array.from({length:5},()=>store.createDocument('de','source:0','invoice',number=>{builds++;return invoice(number);})));assert.equal(builds,0);assert.ok(duplicate.every(row=>row.id===docs[0].id));
  await assert.rejects(store.createDocument('de','broken','invoice',()=>{throw new Error('Invalid snapshot');}),/Invalid snapshot/);
  await assert.rejects(store.createDocument('de','bypass','invoice',()=>invoice('RF0001')),error=>error.status===422);
  assert.equal((await store.documentNumberingStatus('de')).types.invoice.previewNumber,'RF0015');assert.equal(await count(store,'documents'),8);assert.equal(await count(store,'document_number_reservations'),8);
});

test('migration registers exact historical numbers, keeps old sequences and snapshots, and rejects lower starts',async t=>{
  const store=await fixture(t),snapshot={...invoice('INV-2026-000041'),note:'Original immutable fixture'};
  await store.pool.query('INSERT INTO documents(shop_id,id,source_key,snapshot) VALUES($1,$2,$3,$4)',['de','historic-id','invoice:historic',JSON.stringify(snapshot)]);
  await store.pool.query('INSERT INTO document_sequences(shop_id,series,counter) VALUES($1,$2,$3)',['de','invoice-2026',42]);
  await store.init({skipLock:true});await store.init({skipLock:true});
  assert.deepEqual((await store.document('de','historic-id')).snapshot,snapshot);assert.equal((await store.pool.query('SELECT counter FROM document_sequences WHERE shop_id=$1',['de'])).rows[0].counter,42);assert.equal(await count(store,'document_number_reservations'),1);
  const before=await store.documentNumberingStatus('de');assert.equal(before.types.invoice.nextNumber,43);assert.equal(before.types.invoice.lastNumber,snapshot.number);
  await assert.rejects(store.saveDocumentNumbering('de',rf(),0),error=>error.status===409&&error.message==='Starting number is below the used numbering range.');
  const saved=await store.saveDocumentNumbering('de',rf({startNumber:50}),0);assert.equal(saved.types.invoice.previewNumber,'RF0050');
  const created=await store.createDocument('de','new-source','invoice',invoice);assert.equal(created.snapshot.number,'RF0050');
  await assert.rejects(store.saveDocumentNumbering('de',rf({startNumber:49}),1),{status:409});
  const prefixOnly=rf({prefix:'NEW',padding:2,startNumber:50});assert.equal((await store.saveDocumentNumbering('de',prefixOnly,1)).types.invoice.previewNumber,'NEW51');
  assert.deepEqual((await store.createDocument('de','invoice:historic','invoice',()=>{throw new Error('Must reuse');})).snapshot,snapshot);
});

test('cross-type format conflicts are rejected and historical numbers reserve the entire used range',async t=>{
  const store=await fixture(t),same=rf();same.credit={...same.invoice,padding:2};
  await assert.rejects(store.saveDocumentNumbering('de',same,0),error=>error.status===400&&/distinct/.test(error.message));
  await store.pool.query('INSERT INTO documents(shop_id,id,source_key,snapshot) VALUES($1,$2,$3,$4)',['de','legacy-quote','quote:historic',JSON.stringify({type:'quote',number:'RF0007'})]);
  const preview=await store.documentNumberingStatus('de',{settings:rf({startNumber:1})});assert.equal(preview.types.invoice.previewNumber,'RF0008');assert.equal(preview.types.invoice.minimumStartNumber,8);
  await assert.rejects(store.saveDocumentNumbering('de',rf({startNumber:7}),0),{status:409});
  await store.saveDocumentNumbering('de',rf({startNumber:8}),0);assert.equal((await store.createDocument('de','new-invoice','invoice',invoice)).snapshot.number,'RF0008');
});

test('yearly rollover resets only numbered years and replay across a year boundary never consumes a new number',async t=>{
  const store=await fixture(t);store.now=()=>new Date('2026-12-31T23:59:59Z');
  const old=await store.createDocument('de','old-source','invoice',invoice);assert.equal(old.snapshot.number,'INV-2026-000001');
  store.now=()=>new Date('2027-01-01T00:00:00Z');
  const repeated=await store.createDocument('de','old-source','invoice',()=>{throw new Error('Replay must not build');});assert.equal(repeated.id,old.id);
  assert.equal((await store.documentNumberingStatus('de')).types.invoice.previewNumber,'INV-2027-000001');assert.equal(await count(store,'document_sequences'),1);
  assert.equal((await store.createDocument('de','new-year-source','invoice',invoice)).snapshot.number,'INV-2027-000001');
  assert.equal(await count(store,'document_number_reservations'),2);
});

test('continuous counters carry across years and format changes without reusing deleted document numbers',async t=>{
  const store=await fixture(t);store.now=()=>new Date('2026-12-31T23:59:59Z');await store.saveDocumentNumbering('de',rf({startNumber:7}),0);
  const old=await store.createDocument('de','old-source','invoice',invoice);assert.equal(old.snapshot.number,'RF0007');
  await store.pool.query('DELETE FROM documents WHERE shop_id=$1 AND id=$2',['de',old.id]);
  store.now=()=>new Date('2027-01-01T00:00:00Z');const current=await store.documentNumberingStatus('de');assert.equal(current.types.invoice.nextNumber,8);assert.equal(current.types.invoice.usedCount,1);
  const changed=rf({prefix:'NEW',includeYear:true,startNumber:7});const saved=await store.saveDocumentNumbering('de',changed,1);assert.equal(saved.types.invoice.previewNumber,'NEW20270008');
  assert.equal((await store.createDocument('de','new-source','invoice',invoice)).snapshot.number,'NEW20270008');
});

test('settings save and issuance share a lock and no counter advances beyond the database integer range',async t=>{
  const store=await fixture(t);const [saved,doc]=await Promise.all([store.saveDocumentNumbering('de',rf({startNumber:100}),0),store.createDocument('de','racing-source','invoice',invoice)]);
  assert.equal(saved.revision,1);assert.equal(doc.snapshot.number,'RF0100');assert.equal((await store.documentNumberingStatus('de')).types.invoice.nextNumber,101);
  await store.pool.query('UPDATE document_sequences SET counter=$1 WHERE shop_id=$2',[MAX_DOCUMENT_COUNTER,'de']);
  const exhausted=await store.documentNumberingStatus('de');assert.equal(exhausted.types.invoice.exhausted,true);assert.equal(exhausted.types.invoice.nextNumber,null);assert.equal(exhausted.types.invoice.previewNumber,null);
  let builds=0;await assert.rejects(store.createDocument('de','exhausted-source','invoice',number=>{builds++;return invoice(number);}),{status:409});assert.equal(builds,0);assert.equal(await count(store,'documents'),1);
});
