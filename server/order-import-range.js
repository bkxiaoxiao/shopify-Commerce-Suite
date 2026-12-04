import {fail} from './security.js';

export function configuredOrderRange(config,id){return config.orderImportRanges?.[id]??{scope:'all'};}

function yearStart(year,timeZone){
  let formatter;
  try{formatter=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});}catch{fail(502,'Shopify returned an invalid store time zone');}
  const target=Date.UTC(year,0,1),parts=value=>Object.fromEntries(formatter.formatToParts(new Date(value)).filter(part=>part.type!=='literal').map(part=>[part.type,Number(part.value)]));
  let value=target;
  for(let attempt=0;attempt<4;attempt++){
    const p=parts(value),local=Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);
    if(local===target)return new Date(value);
    value+=target-local;
  }
  fail(502,'The order import year could not be resolved in the store time zone');
}

export async function orderImportWindow(shopify,id,range,now=new Date()){
  if(range.scope==='all')return {scope:'all',since:null,until:now.toISOString()};
  if(range.scope!=='year'||!Number.isInteger(range.year)||range.year<2000||range.year>9998)fail(400,'Invalid order import year');
  const result=await shopify.graphql(id,'query CommerceSuiteOrderImportTimeZone{shop{ianaTimezone}}'),timeZone=result?.shop?.ianaTimezone;
  if(typeof timeZone!=='string'||!timeZone)fail(502,'Shopify store time zone is unavailable');
  const since=yearStart(range.year,timeZone),end=yearStart(range.year+1,timeZone),until=new Date(Math.min(now.getTime(),end.getTime()));
  if(since>=until)fail(400,'The selected order import year has not started');
  return {scope:'year',year:range.year,since:since.toISOString(),until:until.toISOString(),timeZone};
}
