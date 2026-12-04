import {createHash} from 'node:crypto';
import {ORDER_SUMMARY_FIELDS} from './shopify.js';
import {orderSummaryFromGraphql} from './order-adapter.js';

const OPERATION_FIELDS='id status type query rootObjectCount objectCount fileSize url errorCode partialDataUrl';
const BATCH_ROWS=500,CHUNK_ROWS=5000,MAX_LINE_BYTES=1024*1024,MAX_CHUNK_BYTES=16*1024*1024;
const error=(code,status=502)=>Object.assign(new Error(`Shopify historical order import: ${code}`),{code,status});
const integer=value=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:typeof value==='string'&&/^\d+$/.test(value)&&Number.isSafeInteger(Number(value))?Number(value):null;
const digest=value=>createHash('sha256').update(value).digest('hex');
const operationName=(shop,sync)=>`CommerceSuiteOrderHistory_${digest(`${shop}\0${sync}`).slice(0,32)}`;
const queryFor=(shop,sync,until,since)=>`query ${operationName(shop,sync)}{orders(query:${JSON.stringify(`${since?`created_at:>='${since}' AND `:''}created_at:${since?'<':'<='}'${until}'`)}){edges{node{${ORDER_SUMMARY_FIELDS}}}}}`;
const operationId=value=>typeof value==='string'&&/^gid:\/\/shopify\/BulkOperation\/[1-9]\d*$/.test(value);
const matching=(operation,query)=>operationId(operation?.id)&&operation.type==='QUERY'&&typeof operation.query==='string'&&operation.query.replace(/\s+/g,'')===query.replace(/\s+/g,'');

function approvedUrl(value){
  let url;try{url=new URL(value);}catch{throw error('BULK_DOWNLOAD_URL_INVALID');}
  if(url.protocol!=='https:'||url.hostname!=='storage.googleapis.com'||url.port||url.username||url.password||url.hash||!/^\/shopify-[a-z0-9-]+\//.test(url.pathname))throw error('BULK_DOWNLOAD_URL_NOT_APPROVED');
  return url.href;
}

/** Full-history export and streaming import. Private export URLs remain in jobs. */
export async function syncOrderHistoryBulk(shopify,shopId,options={}){
  const store=shopify.store,{syncId,jobId,leaseToken,scope}=options,until=new Date(options.until),since=scope==='year'?new Date(options.since):null;
  if(!store||!shopify.config.stores.some(value=>value.id===shopId)||!/^[-A-Za-z0-9_]{1,100}$/.test(syncId||'')||!jobId||!leaseToken||!['all','year'].includes(scope)||options.strategy!=='bulk'||(scope==='all'?options.since!==null:!Number.isInteger(options.year)||options.year<2000||options.year>9999||!Number.isFinite(since.getTime())||since>=until||until-since>368*86400000)||!Number.isFinite(until.getTime())||until.getTime()>Date.now()+60000)throw error('BULK_REQUEST_INVALID',400);
  const untilIso=until.toISOString(),sinceIso=since?since.toISOString():null,expectedQuery=queryFor(shopId,syncId,untilIso,sinceIso);
  const transact=fn=>store.transaction(async client=>{
    const state=(await client.query("SELECT value FROM app_state WHERE shop_id=$1 AND key='last-order-sync' FOR UPDATE",[shopId])).rows[0]?.value;
    if(!state||state.syncId!==syncId)return {orders:0,skipped:'obsolete_sync'};
    if(state.scope!==scope||state.strategy!=='bulk'||state.since!==sinceIso||state.until!==untilIso||scope==='year'&&state.year!==options.year)throw error('BULK_STATE_CHANGED',409);
    const job=(await client.query("SELECT payload FROM jobs WHERE id=$1 AND shop_id=$2 AND lease_token=$3 AND status='running' FOR UPDATE",[jobId,shopId,leaseToken])).rows[0];
    if(!job)throw error('BULK_LEASE_LOST',409);
    if(job.payload.syncId!==syncId||job.payload.scope!==scope||job.payload.strategy!=='bulk'||job.payload.since!==sinceIso||job.payload.until!==untilIso||scope==='year'&&job.payload.year!==options.year)throw error('BULK_JOB_CHANGED',409);
    if(job.payload.ordersPageApplied===true)return {orders:0,duplicate:true,complete:state.complete===true};
    return fn(client,state,job.payload);
  });
  let initial;
  const loaded=await transact(async(_,state,payload)=>{initial={state,payload};return null;});
  if(loaded)return loaded;
  if(!(await shopify.orderReadAccess(shopId)).allOrders)throw error('SHOPIFY_ALL_ORDERS_REQUIRED',412);
  const bulk=initial.payload.bulk||{phase:'start'},phase=bulk.phase;
  if(!['start','poll','ingest'].includes(phase))throw error('BULK_PHASE_INVALID',400);

  async function saveState(client,state,patch){
    const next={...state,...patch,updatedAt:new Date().toISOString()};delete next.lastErrorCode;
    await client.query("UPDATE app_state SET value=$2,revision=revision+1,updated_at=now() WHERE shop_id=$1 AND key='last-order-sync'",[shopId,JSON.stringify(next)]);
    return next;
  }
  async function continuation(client,payload,privateBulk,delay=0){
    const next={resource:'orders',scope,strategy:'bulk',since:sinceIso,until:untilIso,...(scope==='year'?{year:options.year}:{}),syncId,bulk:privateBulk};
    const id=`orders-bulk:${shopId}:${syncId}:${digest(JSON.stringify([privateBulk.phase,privateBulk.operationId,privateBulk.offset,privateBulk.pollRound,privateBulk.recoveryRound])).slice(0,24)}`;
    await store.enqueue(shopId,'sync',next,id,client);
    if(delay)await client.query("UPDATE jobs SET run_at=now()+($2 * interval '1 second') WHERE id=$1 AND status='pending'",[id,delay]);
    await client.query("UPDATE jobs SET payload=payload || jsonb_build_object('ordersPageApplied',true) WHERE id=$1 AND lease_token=$2",[jobId,leaseToken]);
  }
  async function finishStep(privateBulk,statePatch,delay=0){
    return transact(async(client,state,payload)=>{
      await saveState(client,state,statePatch);
      await continuation(client,payload,privateBulk,delay);
      return {orders:0,complete:false,phase:statePatch.phase};
    });
  }
  async function completeEmpty(){
    return transact(async(client,state)=>{
      if(state.count)throw error('BULK_COUNT_MISMATCH');
      await saveState(client,state,{phase:'complete',status:'complete',complete:true,count:0});
      await client.query("UPDATE jobs SET payload=payload || jsonb_build_object('ordersPageApplied',true) WHERE id=$1 AND lease_token=$2",[jobId,leaseToken]);
      return {orders:0,complete:true};
    });
  }
  async function findStarted(){
    let after=null;
    for(let pages=0;pages<10;pages++){
      const data=await shopify.graphql(shopId,`query CommerceSuiteFindHistoricalExport($query:String!,$after:String){bulkOperations(first:25,after:$after,query:$query){nodes{${OPERATION_FIELDS}}pageInfo{hasNextPage endCursor}}}`,{query:`operation_type:query AND created_at:>='${initial.state.startedAt||untilIso}'`,after});
      const value=data?.bulkOperations;
      if(!Array.isArray(value?.nodes)||typeof value.pageInfo?.hasNextPage!=='boolean')throw error('BULK_RECOVERY_RESPONSE_INVALID');
      const matches=value.nodes.filter(item=>matching(item,expectedQuery));
      if(matches.length>1)throw error('BULK_RECOVERY_AMBIGUOUS');
      if(matches.length)return matches[0];
      if(!value.pageInfo.hasNextPage)return null;
      if(typeof value.pageInfo.endCursor!=='string'||!value.pageInfo.endCursor||value.pageInfo.endCursor===after)throw error('BULK_RECOVERY_CURSOR_INVALID');
      after=value.pageInfo.endCursor;
    }
    throw error('BULK_RECOVERY_LIMIT');
  }

  if(phase==='start'){
    const recovered=await findStarted();
    if(recovered)return finishStep({phase:'poll',operationId:recovered.id,pollRound:0},{phase:'exporting',status:'running',complete:false},5);
    if(bulk.startAttempted){
      // A timed-out mutation can have been accepted. Wait and recover; never
      // launch a duplicate export merely because its response was lost.
      const round=(integer(bulk.recoveryRound)??0)+1;
      if(round>60)throw error('BULK_START_REQUIRES_REVIEW',412);
      return finishStep({phase:'start',startAttempted:true,recoveryRound:round},{phase:'recovering_export',status:'running',complete:false},10);
    }
    const shop=shopify.config.stores.find(value=>value.id===shopId),token=await shopify.accessToken(shopId);
    const marked=await transact(async(client,state,payload)=>{
      if(payload.bulk?.startAttempted)throw error('BULK_START_ALREADY_ATTEMPTED',409);
      await client.query("UPDATE jobs SET payload=payload || jsonb_build_object('bulk',$3::jsonb) WHERE id=$1 AND lease_token=$2",[jobId,leaseToken,JSON.stringify({phase:'start',startAttempted:true})]);
      await saveState(client,state,{phase:'starting_export',status:'running',complete:false});return null;
    });
    if(marked)return marked;
    let response,result;
    try{
      response=await shopify.fetch(`https://${shop.domain}/admin/api/${shopify.config.shopifyApiVersion}/graphql.json`,{method:'POST',headers:{'Content-Type':'application/json','X-Shopify-Access-Token':token},body:JSON.stringify({query:'mutation CommerceSuiteStartHistoricalExport($query:String!){bulkOperationRunQuery(query:$query,groupObjects:false){bulkOperation{id status}userErrors{field message}}}',variables:{query:expectedQuery}}),signal:AbortSignal.timeout(20000)});
      result=await response.json();
    }catch{throw error('BULK_START_UNCERTAIN');}
    const created=result?.data?.bulkOperationRunQuery;
    const rejected=[400,401,403,422,429].includes(response.status)||Array.isArray(created?.userErrors)&&created.userErrors.length>0||Array.isArray(result?.errors)&&result.errors.length>0&&result.errors.every(value=>['THROTTLED','ACCESS_DENIED','GRAPHQL_VALIDATION_FAILED'].includes(value?.extensions?.code));
    if(rejected){
      await transact(async client=>{await client.query("UPDATE jobs SET payload=payload || jsonb_build_object('bulk',$3::jsonb) WHERE id=$1 AND lease_token=$2",[jobId,leaseToken,JSON.stringify({phase:'start'})]);});
      throw error('BULK_START_REJECTED',422);
    }
    if(!response.ok||!operationId(created?.bulkOperation?.id)||result?.errors?.length)throw error('BULK_START_UNCERTAIN');
    return finishStep({phase:'poll',operationId:created.bulkOperation.id,pollRound:0},{phase:'exporting',status:'running',complete:false},5);
  }

  if(!operationId(bulk.operationId))throw error('BULK_OPERATION_ID_INVALID',400);
  if(phase==='poll'){
    const data=await shopify.graphql(shopId,`query CommerceSuiteHistoricalExport($id:ID!){bulkOperation(id:$id){${OPERATION_FIELDS}}}`,{id:bulk.operationId}),operation=data?.bulkOperation;
    if(!matching(operation,expectedQuery)||operation.id!==bulk.operationId)throw error('BULK_OPERATION_MISMATCH');
    if(['CREATED','RUNNING','CANCELING'].includes(operation.status))return finishStep({phase:'poll',operationId:bulk.operationId,pollRound:(integer(bulk.pollRound)??0)+1},{phase:'exporting',status:'running',complete:false},10);
    if(operation.status!=='COMPLETED'||operation.errorCode||operation.partialDataUrl)throw error('BULK_EXPORT_NOT_COMPLETE');
    const expectedCount=integer(operation.rootObjectCount),fileSize=integer(operation.fileSize);
    if(expectedCount===null)throw error('BULK_EXPORT_COUNT_INVALID');
    if(expectedCount===0&&(!operation.url||fileSize===0))return completeEmpty();
    if(fileSize===null||fileSize===0||!expectedCount)throw error('BULK_EXPORT_SIZE_INVALID');
    const url=approvedUrl(operation.url);
    return finishStep({phase:'ingest',operationId:bulk.operationId,url,fileSize,expectedCount,offset:0,processed:0},{phase:'importing',status:'running',complete:false,expectedCount});
  }

  const url=approvedUrl(bulk.url),fileSize=integer(bulk.fileSize),offset=integer(bulk.offset),expectedCount=integer(bulk.expectedCount),processed=integer(bulk.processed);
  if([fileSize,offset,expectedCount,processed].includes(null)||offset>fileSize||processed>expectedCount)throw error('BULK_CHECKPOINT_INVALID',400);
  let response;
  try{response=await shopify.fetch(url,{method:'GET',headers:{Range:`bytes=${offset}-`,'Accept-Encoding':'identity'},redirect:'manual',signal:AbortSignal.timeout(25000)});}catch{throw error('BULK_DOWNLOAD_UNAVAILABLE');}
  const rejectDownload=async code=>{try{await response.body?.cancel();}catch{}throw error(code);};
  if(![200,206].includes(response.status)||!response.body?.getReader)await rejectDownload('BULK_DOWNLOAD_REJECTED');
  if(response.headers.get('content-encoding')&&!['identity'].includes(response.headers.get('content-encoding')))await rejectDownload('BULK_DOWNLOAD_ENCODING_INVALID');
  if(response.status===206){const match=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range')||'');if(!match||Number(match[1])!==offset||Number(match[3])!==fileSize||Number(match[2])!==fileSize-1)await rejectDownload('BULK_DOWNLOAD_RANGE_INVALID');}
  const reader=response.body.getReader(),deadline=Date.now()+20000,decoder=new TextDecoder('utf-8',{fatal:true});
  let skip=response.status===200?offset:0,position=offset,pending=Buffer.alloc(0),batch=[],checkpointOffset=offset,checkpointCount=processed,rows=0,downloaded=0,eof=false,stopped=false;
  async function persistBatch(){
    if(!batch.length)return;
    const batchData=batch;batch=[];const nextOffset=position,nextCount=checkpointCount+batchData.length;
    const result=await transact(async(client,state,payload)=>{
      const current=payload.bulk;
      if(current?.phase!=='ingest'||current.offset!==checkpointOffset||current.processed!==checkpointCount||current.operationId!==bulk.operationId)throw error('BULK_CHECKPOINT_CHANGED',409);
      if(nextCount>expectedCount)throw error('BULK_COUNT_MISMATCH');
      await client.query("INSERT INTO orders(shop_id,id,data) SELECT $1,item->>'id',item FROM jsonb_array_elements($2::jsonb) item ON CONFLICT(shop_id,id) DO UPDATE SET data=EXCLUDED.data,updated_at=now() WHERE COALESCE(orders.data->>'sourceUpdatedAt','')<=EXCLUDED.data->>'sourceUpdatedAt'",[shopId,JSON.stringify(batchData)]);
      await client.query('DELETE FROM orders WHERE shop_id=$1 AND id=ANY($2::text[])',[shopId,batchData.map(value=>value.id.split('/').at(-1))]);
      await client.query("UPDATE jobs SET payload=payload || jsonb_build_object('bulk',$3::jsonb) WHERE id=$1 AND lease_token=$2",[jobId,leaseToken,JSON.stringify({...bulk,offset:nextOffset,processed:nextCount})]);
      await saveState(client,state,{phase:'importing',status:'running',complete:false,count:(state.count||0)+batchData.length,reviewRequiredCount:(state.reviewRequiredCount||0)+batchData.filter(value=>!value.invoiceEligible).length});
      return null;
    });
    if(result)throw error('BULK_SYNC_SUPERSEDED',409);
    checkpointOffset=nextOffset;checkpointCount=nextCount;
  }
  async function line(bytes,newOffset){
    if(!bytes.length||bytes.length>MAX_LINE_BYTES)throw error('BULK_JSONL_LINE_INVALID');
    let node,summary;try{node=JSON.parse(decoder.decode(bytes));if(node.__parentId)throw error('BULK_UNEXPECTED_CHILD');summary=orderSummaryFromGraphql(node);}catch{throw error('BULK_JSONL_ORDER_INVALID');}
    if((since?Date.parse(summary.createdAt)>=until.getTime():Date.parse(summary.createdAt)>until.getTime())||since&&Date.parse(summary.createdAt)<since.getTime())throw error('BULK_ORDER_OUTSIDE_SNAPSHOT');
    batch.push(summary);position=newOffset;rows++;
    if(batch.length>=BATCH_ROWS)await persistBatch();
  }
  try{
    while(!stopped){
      if(Date.now()>=deadline||rows>=CHUNK_ROWS||downloaded>=MAX_CHUNK_BYTES){stopped=true;break;}
      const part=await reader.read();
      if(part.done){eof=true;break;}
      let chunk=Buffer.from(part.value.buffer,part.value.byteOffset,part.value.byteLength);
      if(skip){const amount=Math.min(skip,chunk.length);skip-=amount;chunk=chunk.subarray(amount);if(!chunk.length)continue;}
      downloaded+=chunk.length;
      let start=0;
      for(let index=0;index<chunk.length;index++)if(chunk[index]===10){
        const piece=chunk.subarray(start,index);if(pending.length+piece.length>MAX_LINE_BYTES)throw error('BULK_JSONL_LINE_TOO_LARGE');
        const value=pending.length?Buffer.concat([pending,piece]):piece,next=position+pending.length+piece.length+1;
        await line(value.at(-1)===13?value.subarray(0,-1):value,next);pending=Buffer.alloc(0);start=index+1;
        if(rows>=CHUNK_ROWS||Date.now()>=deadline){stopped=true;break;}
      }
      if(stopped)break;
      const rest=chunk.subarray(start);if(pending.length+rest.length>MAX_LINE_BYTES)throw error('BULK_JSONL_LINE_TOO_LARGE');pending=pending.length?Buffer.concat([pending,rest]):Buffer.from(rest);
    }
    if(eof){
      if(skip)throw error('BULK_DOWNLOAD_TRUNCATED');
      if(pending.length)await line(pending,position+pending.length);
      if(position!==fileSize)throw error('BULK_DOWNLOAD_TRUNCATED');
    }
    if(!eof&&!rows)throw error('BULK_DOWNLOAD_NO_PROGRESS');
    await persistBatch();
    if(eof&&checkpointCount!==expectedCount)throw error('BULK_COUNT_MISMATCH');
    return await transact(async(client,state,payload)=>{
      if(payload.bulk?.offset!==checkpointOffset||payload.bulk?.processed!==checkpointCount)throw error('BULK_CHECKPOINT_CHANGED',409);
      if(eof){await saveState(client,state,{phase:'complete',status:'complete',complete:true});await client.query("UPDATE jobs SET payload=payload || jsonb_build_object('ordersPageApplied',true) WHERE id=$1 AND lease_token=$2",[jobId,leaseToken]);}
      else await continuation(client,payload,{...bulk,offset:checkpointOffset,processed:checkpointCount});
      return {orders:rows,complete:eof,phase:eof?'complete':'importing'};
    });
  }catch(cause){if(cause?.code?.startsWith('BULK_'))throw cause;throw error('BULK_STREAM_INTERRUPTED');}
  finally{try{await reader.cancel();}catch{}}
}
