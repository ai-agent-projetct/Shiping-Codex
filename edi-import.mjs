import { createHash } from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import xpath from 'xpath';
import { recordFromRow } from './db.mjs';

export const ediModels={bookings:'Pre-Booking',export_jobs:'Sea Export',import_jobs:'Sea Import',consolidations:'Consolidation',manifest:'Manifest',schedules:'Sailing Schedule'};
const maxXmlBytes=1024*1024;
const qname='[A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?';
const step=new RegExp('^(?:'+qname+'|@'+qname+'|\\*|text\\(\\))(?:\\[[1-9]\\d{0,3}\\])?$');
const identifier=/^[A-Za-z_][A-Za-z0-9_.-]*$/;
const fail=(message,status=422)=>{throw Object.assign(Error(message),{status});};
const text=value=>typeof value==='string'?value.trim():'';
const hash=value=>createHash('sha256').update(value).digest('hex');
const forbidden=new Set(['__proto__','prototype','constructor']);
function stableValues(value) {
  if(Array.isArray(value))return value.map(stableValues);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,stableValues(value[key])]));
  return value;
}

function selector(value,label,{absolute=false}={}) {
  const path=text(value);
  const stripped=path.replace(absolute?/^\.?\/{1,2}/:/^\.\/{1,2}/,'');
  const steps=stripped.split('/');
  if(!path||path.length>300||steps.length>32||(!absolute&&path.startsWith('/'))||
    steps.some((s,i)=>!(step.test(s)||s===''&&i>0&&i<steps.length-1&&steps[i-1]!==''))) {
    fail(`${label} must be an XPath using element, attribute or text steps and optional numeric positions.`);
  }
  return path;
}
function namespaces(raw) {
  if(!text(raw))return {};
  let value;
  try{value=JSON.parse(raw);}catch{fail('Namespace Prefixes must be a JSON object.');}
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.entries(value).length>16||
    Object.entries(value).some(([prefix,uri])=>!identifier.test(prefix)||forbidden.has(prefix)||typeof uri!=='string'||uri.length>350||!uri.trim()))fail('Enter up to 16 namespace prefixes and URIs.');
  return value;
}
const flags={true:true,'1':true,false:false,'0':false};
function toFieldValue(raw,type,field) {
  if(!raw)return undefined;
  if(type==='boolean') {
    const key=raw.toLowerCase();
    if(!Object.hasOwn(flags,key))fail(`"${field}" requires true, false, 1 or 0.`);
    return flags[key];
  }
  if(raw.length>5000)fail(`"${field}" exceeds the maximum value length.`);
  return raw;
}
const baseFields=def=>new Set((def.sections || []).flatMap(s=>s.fields).concat(Object.values(def.tabContent || {}).flatMap(tab=>tab.fields || [])).filter(field=>!def.computed?.includes(field)));

export function compileEdiTemplate(values,models) {
  const candidate=text(values.Model);
  const model=Object.hasOwn(ediModels,candidate)?candidate:Object.keys(ediModels).find(key=>ediModels[key]===candidate);
  if(!model||!models[model])fail('Select a supported destination model.');
  if(values.Modes!=='XML')fail('Choose XML as the EDI template mode.');
  const def=models[model],common=selector(values['Comman Xpath'],'Comman Xpath',{absolute:true});
  const key=selector(values['Record Key XPath'],'Record Key XPath');
  const map=values.lines?.['Template Maps'];
  if(!Array.isArray(map)||!map.length||map.length>80)fail('Add one to 80 template mappings.');
  const primary=[],children=new Map(),base=baseFields(def);
  const mapped=new Set();
  for(const line of map) {
    const tableName=text(line.Table),field=text(line['Field Map']);
    const kind=text(line['Find based on'] || 'XPath').toLowerCase();
    if(!['xpath','constant'].includes(kind))fail('Find based on must be XPath or Constant.');
    const table=tableName&&(def.tables || []).find(t=>t.title===tableName&&!t.readOnly);
    if(forbidden.has(field)||!field||!(tableName?table?.columns?.includes(field)&&!table.computed?.includes(field):base.has(field)))fail(`"${field}" is not an editable destination field${tableName?` in "${tableName}"`:''}.`);
    const token=JSON.stringify([tableName,field]);
    if(mapped.has(token))fail(`Map "${field}" only once per section.`);
    mapped.add(token);
    const entry={field,kind,expression:kind==='xpath'?selector(line.XPath,`XPath for ${field}`):text(line.XPath),type:table?.fieldTypes?.[field] || def.fieldTypes?.[field]};
    if(!tableName){primary.push(entry);continue;}
    const path=selector(line['Row XPath'],`Row XPath for ${tableName}`);
    const group=children.get(tableName) || {path,fields:[]};
    if(group.path!==path)fail(`Use the same Row XPath for all "${tableName}" mappings.`);
    group.fields.push(entry);
    children.set(tableName,group);
  }
  if(!primary.length&&!children.size)fail('Add a destination field mapping.');
  return {model,common,key,primary,children,select:xpath.useNamespaces(namespaces(values['Namespace Prefixes']))};
}

function xmlDocument(xml) {
  if(typeof xml!=='string'||!text(xml)||Buffer.byteLength(xml)>maxXmlBytes||xml.includes('\uFFFD'))fail('Choose a UTF-8 XML file up to 1 MB.');
  if(/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml))fail('Document types and external entities are unsupported.');
  let doc;
  try {doc=new DOMParser({onError:()=>{throw Error('XML syntax error.');}}).parseFromString(xml,'application/xml');}
  catch{fail('The file is not well-formed XML.');}
  const nodes=[{node:doc,depth:0}];
  let count=0;
  while(nodes.length){
    const {node,depth}=nodes.pop();
    if(depth>64||++count>35000)fail('The XML document is too deeply nested or has too many nodes.');
    for(let child=node.lastChild;child;child=child.previousSibling)nodes.push({node:child,depth:depth+1});
  }
  return doc;
}

export function inspectEdiTree(xml) {
  const doc=xmlDocument(xml),root=doc.documentElement;
  const paths=new Map(),prefixes=new Map();
  const next=[{node:root,path:'/'+root.nodeName}];
  const count=(path,uri='')=>{
    const current=paths.get(path);
    if(current){current.count++;return;}
    paths.set(path,{path,count:1,namespace:uri || ''});
  };
  while(next.length){
    const {node,path}=next.pop();
    count(path,node.namespaceURI);
    if(node.namespaceURI)prefixes.set(node.prefix || '(default)',node.namespaceURI);
    for(const attr of Array.from(node.attributes || []))if(!/^xmlns(?::|$)/.test(attr.nodeName)){
      count(path+'/@'+attr.nodeName,attr.namespaceURI);
      if(attr.prefix&&attr.namespaceURI)prefixes.set(attr.prefix,attr.namespaceURI);
    }
    for(let child=node.lastChild;child;child=child.previousSibling)if(child.nodeType===1)next.push({node:child,path:path+'/'+child.nodeName});
  }
  return {paths:[...paths.values()].slice(0,300),total:paths.size,namespaces:[...prefixes].map(([prefix,uri])=>({prefix,uri}))};
}

function resultNodes(select,expression,context) {
  try{return select(expression,context);}
  catch{fail(`XPath evaluation failed for "${expression}". Check the namespaces and path.`);}
}
function scalar(select,expression,context,label) {
  const results=resultNodes(select,expression,context);
  if(!Array.isArray(results)||results.length>1)fail(`"${label}" matched more than one value.`);
  const node=results[0];
  if(node&&[1,2,3,4].includes(node.nodeType))return text(node.nodeType===1?node.textContent:node.nodeValue);
  return '';
}
function assign(select,mappings,context) {
  const values={};
  for(const {field,kind,expression,type} of mappings) {
    const value=toFieldValue(kind==='constant'?expression:scalar(select,expression,context,field),type,field);
    if(value!==undefined)values[field]=value;
  }
  return values;
}

export function ediTemplateOptions(db) {
  return db.prepare("SELECT * FROM records WHERE model='edi_template' AND archived=0 ORDER BY id").all().map(recordFromRow)
    .filter(row=>row.values.Active===true&&row.values.Modes==='XML').map(({id,version,number,values})=>({id,version,name:values['Template Name'] || number,code:values['Short Code'],model:values.Model}));
}

export function prepareEdiImport(db,data,models,validate) {
  if(!Number.isInteger(data.templateId)||data.templateId<1)fail('Select an active EDI template.');
  const template=recordFromRow(db.prepare("SELECT * FROM records WHERE model='edi_template' AND id=? AND archived=0").get(data.templateId));
  if(!template||template.values.Active!==true)fail('Select an active EDI template.');
  if(template.version!==data.templateVersion)fail('The EDI template changed. Reload and validate again.',409);
  const {model,select,common,key,primary,children}=compileEdiTemplate(template.values,models);
  const document=xmlDocument(data.xml);
  const matches=resultNodes(select,common,document);
  if(!Array.isArray(matches)||!matches.length||matches.length>200||matches.some(node=>node.nodeType!==1))fail('Comman Xpath must match one to 200 record elements.');
  const existing=db.prepare('SELECT records.id, records.number, edi_import_items.fingerprint FROM edi_import_items JOIN records ON records.id=edi_import_items.record_id WHERE template_id=? AND external_key=?');
  const used=new Set();
  let childCount=0;
  const rows=matches.map((node,index)=>{
    try {
      const externalKey=scalar(select,key,node,'Record Key XPath');
      if(!externalKey||externalKey.length>160||used.has(externalKey))fail('Record keys must be present and unique in the file.');
      used.add(externalKey);
      const values=assign(select,primary,node);
      for(const [name,group] of children) {
        const nodes=resultNodes(select,group.path,node);
        if(!Array.isArray(nodes)||nodes.some(child=>child.nodeType!==1)||nodes.length>250||(childCount+=nodes.length)>4000)fail(`"${name}" must match XML row elements within the import limit.`);
        values.lines ||= {};
        values.lines[name]=nodes.map(child=>assign(select,group.fields,child));
      }
      const valid=validate(model,values);
      const fingerprint=hash(JSON.stringify(stableValues(valid)));
      const saved=existing.get(template.id,externalKey);
      if(saved&&saved.fingerprint!==fingerprint)fail(`Record key "${externalKey}" is already imported with different values.`,409);
      return {key:externalKey,values:valid,fingerprint,existing:saved&&{id:saved.id,number:saved.number}};
    } catch(error){fail(`EDI record ${index+1}: ${error.message}`,error.status);}
  });
  return {model,rows};
}

export function importJsonSpecifications(json,definition) {
  if(typeof json!=='string'||!json.trim()||Buffer.byteLength(json)>maxXmlBytes)fail('Choose a UTF-8 JSON file up to 1 MB.');
  let data;
  try {data=JSON.parse(json.replace(/^\uFEFF/,''));}
  catch {fail('The selected file is not valid JSON.');}
  const records=Array.isArray(data)?data:[data];
  if(!records.length||records.length>100)fail('Import one to 100 product JSON specifications at a time.');
  const fields=baseFields(definition);
  const tables=new Map((definition.tables || []).map(t=>[t.title,new Set(t.columns)]));
  const seen=new Set();
  return records.map((record,index)=>{
    const label=`Specification ${index+1}`;
    if(!record||typeof record!=='object'||Array.isArray(record)||Object.keys(record).some(key=>key!=='lines'&&!fields.has(key)))fail(`${label} has an unknown field.`);
    if(!text(record['Specification Name'])||!text(record.Model)||!text(record['Json Type']))fail(`${label} requires Specification Name, Model and Json Type.`);
    if(Object.entries(record).some(([key,value])=>key!=='lines'&&!(typeof value==='string'||typeof value==='boolean')))fail(`${label} must use text and boolean field values.`);
    const key=JSON.stringify([record['Specification Name'].trim(),record.Model.trim()]);
    if(seen.has(key))fail(`${label} duplicates another specification in this file.`);
    seen.add(key);
    if(record.lines!==undefined){
      if(!record.lines||typeof record.lines!=='object'||Array.isArray(record.lines))fail(`${label} has invalid lines.`);
      for(const [name,items] of Object.entries(record.lines)) {
        if(!tables.has(name)||!Array.isArray(items)||items.length>200||items.some(row=>!row||typeof row!=='object'||Array.isArray(row)||
          Object.entries(row).some(([field,value])=>!tables.get(name).has(field)||typeof value!=='string')))fail(`${label} has an invalid "${name}" table.`);
      }
    }
    return {...record,'Specification Name':record['Specification Name'].trim(),Model:record.Model.trim()};
  });
}
