import {fail} from '../security.js';

export const DOCUMENT_TYPES=Object.freeze(['invoice','credit','quote']);
export const NUMBERING_KEY='document-numbering';
export const MAX_DOCUMENT_COUNTER=2147483647;
const prefixes={invoice:'INV',credit:'CN',quote:'QUO'};
const properties=new Set(['prefix','includeYear','padding','startNumber','resetYearly','separator']);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;

export function validateNumberingSettings(input={}){
  if(!object(input)||Object.keys(input).some(key=>!DOCUMENT_TYPES.includes(key)))fail(400,'Invalid document numbering settings.');
  const settings={};
  for(const type of DOCUMENT_TYPES){
    const source=Object.hasOwn(input,type)?input[type]:{};
    if(!object(source)||Object.keys(source).some(key=>!properties.has(key)))fail(400,'Invalid document numbering fields.');
    const value={prefix:prefixes[type],includeYear:true,padding:6,startNumber:1,resetYearly:true,separator:'-',...source};
    if(typeof value.prefix!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$/.test(value.prefix))fail(400,'Numbering prefix must contain 1 to 24 letters, numbers, underscores or hyphens.');
    if(/^PREVIEW(?:-|$)/i.test(value.prefix)||(type==='invoice'&&/^(?:QUO|QUOTE)(?:-|$)/i.test(value.prefix)))fail(400,'This prefix is reserved for previews or quotations.');
    if(typeof value.includeYear!=='boolean'||typeof value.resetYearly!=='boolean')fail(400,'Numbering year options must be boolean.');
    if(value.resetYearly&&!value.includeYear)fail(400,'Yearly numbering reset requires the year in the number.');
    if(!Number.isInteger(value.padding)||value.padding<1||value.padding>12)fail(400,'Numbering padding must be between 1 and 12.');
    if(!Number.isInteger(value.startNumber)||value.startNumber<1||value.startNumber>MAX_DOCUMENT_COUNTER)fail(400,'Starting number must be between 1 and 2147483647.');
    if(!['-',''].includes(value.separator))fail(400,'Numbering separator must be a hyphen or empty.');
    settings[type]=value;
  }
  return settings;
}

export function numberingYear(at=new Date()){
  const date=at instanceof Date?at:new Date(at);
  if(!Number.isFinite(date.getTime()))fail(400,'Invalid numbering date.');
  return date.getUTCFullYear();
}
export function documentNumberStem(config,at=new Date()){
  return `${config.prefix}${config.separator}${config.includeYear?`${numberingYear(at)}${config.separator}`:''}`;
}
export function documentNumberSeries(type,config,at=new Date()){
  if(!DOCUMENT_TYPES.includes(type))fail(400,'Invalid document type.');
  return `${type}-${config.resetYearly?numberingYear(at):'continuous'}`;
}
export function formatDocumentNumber(type,config,counter,at=new Date()){
  if(!DOCUMENT_TYPES.includes(type)||!Number.isInteger(counter)||counter<1||counter>MAX_DOCUMENT_COUNTER)fail(409,'Document numbering range is exhausted.');
  return `${documentNumberStem(config,at)}${String(counter).padStart(config.padding,'0')}`;
}
export function assertDistinctNumberingFormats(settings,at=new Date()){
  const stems=DOCUMENT_TYPES.map(type=>documentNumberStem(settings[type],at));
  if(new Set(stems).size!==stems.length)fail(400,'Document types must use distinct numbering formats.');
}
