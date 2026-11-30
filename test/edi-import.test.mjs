import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.mjs';

const config={
  'Template Name':'QA Namespaced Shipments','Short Code':'QA-XML',Model:'Sea Export',Modes:'XML',
  'Comman Xpath':'/q:Jobs/q:Job','Record Key XPath':'@id','Namespace Prefixes':'{"q":"urn:qa:shipments"}',Active:true,
  lines:{'Template Maps':[
    ...[['Job Date','2026-11-26'],['Shipment Type','Sea Export'],['Cargo Type','FCL'],['Transport Mode','Sea'],['Responsible','QA Operator'],['Company','QA Company']].map(([field,value])=>({'Field Map':field,'Find based on':'Constant',XPath:value})),
    {'Field Map':'Origin',XPath:'q:Origin'},{'Field Map':'Destination',XPath:'q:Destination'},
    {Table:'Parties','Row XPath':'q:Parties/q:Party','Field Map':'Party Type',XPath:'@kind'},
    {Table:'Parties','Row XPath':'q:Parties/q:Party','Field Map':'Party',XPath:'text()'},
    {Table:'Container Detail','Row XPath':'q:Boxes/q:Box','Field Map':'Container',XPath:'@number'},
    {Table:'Container Detail','Row XPath':'q:Boxes/q:Box','Field Map':'Size/Type',XPath:'@size'}
  ]}
};
const shipment=(id,port)=>`<q:Job id="${id}"><q:Origin>QA Origin</q:Origin>${port?`<q:Destination>${port}</q:Destination>`:''}<q:Parties><q:Party kind="Principal">QA Principal</q:Party></q:Parties><q:Boxes><q:Box number="QA-0001" size="40HC"/></q:Boxes></q:Job>`;
const xml=(...jobs)=>`<q:Jobs xmlns:q="urn:qa:shipments">${jobs.join('')}</q:Jobs>`;

test('EDI, JSON specifications and child lists preserve mappings and persist through normal API routes',async t=>{
  const password='edi-tests-only',app=createApp({dbPath:':memory:',adminPassword:password});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const host=`http://127.0.0.1:${app.server.address().port}`,headers={'content-type':'application/json'};
  async function call(path,method='GET',body,expected=200) {
    const response=await fetch(host+path,{method,headers,body:JSON.stringify(body)});
    const data=await response.json();
    assert.equal(response.status,expected,JSON.stringify(data));
    return {data,cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  const create=async (model,values)=>(await call('/api/records/'+model,'POST',{values},201)).data;
  const load=async (model,id)=>(await call('/api/records/'+model+'/'+id)).data;
  let savedJob,template;
  try {
    await call('/api/edi/options','GET',undefined,401);
    const login=await call('/api/login','POST',{email:'admin@cargo.local',password});
    headers.cookie=login.cookie;headers['x-csrf-token']=login.data.csrf;
    await t.test('XML validation maps namespaced parent and child fields before atomic import',async()=>{
      template=await create('edi_template',config);
      const menu=(await call('/api/edi/options')).data.templates;
      assert.equal(menu[0].id,template.id);
      const req={templateId:template.id,templateVersion:template.version,xml:xml(shipment('A-001','QA Destination'))};
      const report=(await call('/api/edi/preview','POST',req)).data;
      assert.equal(report.rows[0].key,'A-001');
      assert.equal(report.rows[0].values.lines.Parties[0].Party,'QA Principal');
      assert.deepEqual(report.rows[0].values.lines['Container Detail'],[{Container:'QA-0001','Size/Type':'40HC'}]);
      const tree=(await call('/api/edi/tree','POST',{xml:req.xml})).data;
      assert.equal(tree.paths.find(row=>row.path==='/q:Jobs/q:Job/@id').count,1);
      assert.deepEqual(tree.namespaces,[{prefix:'q',uri:'urn:qa:shipments'}]);
      await call('/api/edi/import','POST',{...req,xml:xml(shipment('A-001','QA Destination'),shipment('A-002',''))},422);
      assert.equal((await call('/api/records/export_jobs')).data.total,0);
      const imported=(await call('/api/edi/import','POST',req,201)).data;
      savedJob=await load('export_jobs',imported.records[0].id);
      assert.equal(savedJob.values.Destination,'QA Destination');
      assert.equal((await call('/api/edi/import','POST',req,201)).data.skipped,1);
      await call('/api/edi/import','POST',{...req,xml:xml(shipment('A-001','Changed destination'))},409);
      await call('/api/edi/preview','POST',{...req,xml:'<!DOCTYPE x><x/>'},422);
      await call('/api/edi/preview','POST',{...req,xml:'<Jobs>'},422);
      await call('/api/edi/preview','POST',{...req,templateVersion:0},409);
      assert.equal((await call('/api/records/export_jobs')).data.total,1);
    });
    await t.test('product specifications import into the existing master and preserve existing records',async()=>{
      const record={'Specification Name':'QA Specification',Model:'QA Shipping','Json Type':'Object','Keep Structure':true,lines:{'Linked Properties':[{'Display Name':'Item'}]}};
      const payload={json:JSON.stringify([record])};
      assert.equal((await call('/api/json-specifications/preview','POST',payload)).data.total,1);
      const result=(await call('/api/json-specifications/import','POST',payload,201)).data;
      const saved=await load('product_json_specifications',result.records[0].id);
      assert.equal(saved.values['Keep Structure'],true);
      assert.equal((await call('/api/json-specifications/import','POST',payload,201)).data.skipped,1);
      await call('/api/json-specifications/import','POST',{json:JSON.stringify({...record,Unknown:'Value'})},422);
    });
    await t.test('container lines require compatible principals and preserve the repair and job links',async()=>{
      const payload={id:savedJob.id,model:savedJob.model,version:savedJob.version,container:'QA-0002'};
      await create('container_registry',{'Container Number':'QA-0002','Principal Associated':'QA Principal','Size/Type':'20GP'});
      await create('container_registry',{'Container Number':'QA-0003','Principal Associated':'Another principal','Size/Type':'20GP'});
      await call('/api/container-lines','POST',{...payload,container:'QA-0003'},422);
      const updated=(await call('/api/container-lines','POST',payload,201)).data;
      assert.equal(updated.values.lines['Container Detail'].length,2);
      await call('/api/container-lines','POST',payload,409);
      await call('/api/container-lines','POST',{...payload,version:updated.version},409);
      const result=(await call('/api/operation-reports/container_lines?search=QA-0002')).data;
      assert.equal(result.total,1);
      assert.equal(result.rows[0].recordId,savedJob.id);
      const repair=await create('repairs',{Subjects:'QA inspection',Principal:'QA Principal',Responsible:'QA staff',Currency:'PKR',lines:{'Repair Job':[{Activity:'QA seal',Quantity:2,'Unit Price':3}]}});
      const report=(await call('/api/operation-reports/repair_jobs?search=QA%20seal')).data;
      assert.equal(report.total,1);
      assert.equal(report.rows[0].recordId,repair.id);
      assert.equal(report.rows[0].Subtotal,6);
      const filter='/api/operation-reports/repair_jobs?search=QA%20seal&contains=seal&field=';
      assert.equal((await call(filter+'Activity')).data.total,1);
      assert.equal((await call(filter+'Description')).data.total,0);
    });
  } finally {await app.close();}
});
