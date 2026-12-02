import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchTariffs,applyTariffs,validateTariff } from '../tariffs.mjs';
import { createApp } from '../server.mjs';
import { renderForm } from '../public/forms.mjs';
import { tariffAction } from '../public/tariffs.mjs';

const booking=()=>({Date:'2026-11-23',Currency:'PKR','Shipment Type':'[EXP] Export','Transport Mode':'[SEA] Sea Freight','Cargo Type':'[FCL] Full Container Load',Company:'Local Shipping',Origin:'Karachi','Origin Port':'PKKHI',Destination:'Jebel Ali','Destination Port':'AEJEA','HAZ?':false,lines:{'Container Summary':[{'Container Type':'40HC',Count:2,Commodity:'Coffee'}],Charges:[{'Charge Type':'Manual handling','No of Units':1,'Cost Rate per Unit':7,'Sell Rate per Unit':9}]}});
const card=(id=1,kind='Buy Tariff')=>({id,version:1,number:`LOCAL-TAR-${id}`,state:'Approved',values:{'Tariff Name':'Local synthetic rate','Tariff Type':kind,'Tariff Base':'Normal',Currency:'PKR',Operation:'Export','Transport Mode':'Sea Freight','Cargo Types':'FCL',Company:'Local Shipping','Origin Port':'PKKHI','Destination Port':'AEJEA','Valid From':'2026-11-01','Valid to':'2026-11-30',lines:{Charges:[{Charges:'Ocean freight','Tariff Base':'Normal','Measurement Type':'Per Container',Slabs:[{'Size Type':'40HC',Commodity:'Coffee','Empty Container':false,'Is HAZ':false,Rate:'10.25'}]}]}}});

test('normal tariff matching enforces date, currency, route, container, commodity and flags',()=>{
  const input=booking(),tariff=card();const match=matchTariffs([tariff],input,'buy');assert.equal(match.matches.length,1);assert.equal(match.matches[0].quantity,2);assert.equal(match.matches[0].rate,10.25);
  for(const override of [{Currency:'USD'},{Date:'2026-12-01'},{'Origin Port':'OTHER'},{'Destination Port':'OTHER'},{'Shipment Type':'[IMP] Import'},{'Transport Mode':'Air Freight'},{'HAZ?':true}])assert.equal(matchTariffs([tariff],{...input,...override},'buy').matches.length,0,JSON.stringify(override));
  for(const override of [{'Container Type':'20GP'},{Commodity:'Machinery'}]) {const changed=booking();Object.assign(changed.lines['Container Summary'][0],override);assert.equal(matchTariffs([tariff],changed,'buy').matches.length,0);}
  assert.equal(matchTariffs([{...tariff,state:'Draft'}],input,'buy').matches.length,0);
  assert.throws(()=>matchTariffs([tariff],{...input,Date:'2026-02-30'},'buy'),/date/);
  assert.throws(()=>matchTariffs([tariff],{...input,lines:{'Container Summary':[{Count:1.5}]}},'buy'),/whole/);
});

test('flat normal rows work, while ambiguous, commission, slab and unknown basis calculations are excluded',()=>{
  const tariff=card(),charge=tariff.values.lines.Charges[0];charge['Measurement Type']='Per Shipment';charge.Slabs=[{Rate:15}];let matched=matchTariffs([tariff],booking(),'buy');assert.equal(matched.matches[0].quantity,1);assert.equal(matched.matches[0].rate,15);
  charge.Slabs[0]['Size Type']='40HC';assert.equal(matchTariffs([tariff],booking(),'buy').matches.length,0);delete charge.Slabs[0]['Size Type'];
  charge['Tariff Base']='Slab';matched=matchTariffs([tariff],booking(),'buy');assert.equal(matched.matches.length,0);assert.match(matched.excluded[0].reason,/Slab/);charge['Tariff Base']='Normal';
  charge.Slabs[0].Commission=true;matched=matchTariffs([tariff],booking(),'buy');assert.equal(matched.matches.length,0);assert.match(matched.excluded[0].reason,/commission/);delete charge.Slabs[0].Commission;
  charge['Measurement Type']='Per KG';assert.equal(matchTariffs([tariff],booking(),'buy').matches.length,0);
  const ambiguous=card();ambiguous.values.lines.Charges[0].Slabs.push({Rate:99});assert.equal(matchTariffs([ambiguous],booking(),'buy').matches.length,0);
  assert.throws(()=>validateTariff({...card().values,'Valid to':'2026-10-01'}),/on or after/);
  assert.throws(()=>validateTariff({...card().values,lines:{Charges:[{Charges:'Freight','Tariff Base':'Normal','Measurement Type':'Per Shipment',Slabs:[{Rate:-1}]}]}}),/non-negative/);
});

test('buy/sell applications are idempotent, preserve manual rows and reject stale/ambiguous selections',()=>{
  const buy=card(),sell=card(2,'Sell Tariff');sell.values.lines.Charges[0].Slabs[0].Rate=20.5;
  const original=booking(),copy=structuredClone(original),buyKey=matchTariffs([buy],original,'buy').matches[0].key;
  let result=applyTariffs([buy],original,'buy',[buyKey]);assert.deepEqual(original,copy);assert.equal(result.values.lines.Charges.length,2);assert.equal(result.values.lines.Charges[0]['Cost Rate per Unit'],7);assert.equal(result.values.lines.Charges[1]['Cost Rate per Unit'],10.25);
  result=applyTariffs([buy],result.values,'buy',[buyKey]);assert.equal(result.values.lines.Charges.length,2);
  const sellKey=matchTariffs([sell],result.values,'sell').matches[0].key;result=applyTariffs([sell],result.values,'sell',[sellKey]);assert.equal(result.values.lines.Charges.length,2);assert.equal(result.values.lines.Charges[1]['Sell Rate per Unit'],20.5);assert.ok(result.values.lines.Charges[1]['Tariff Sources'].buy);assert.ok(result.values.lines.Charges[1]['Tariff Sources'].sell);
  assert.throws(()=>applyTariffs([{...buy,version:2}],result.values,'buy',[buyKey]),/changed/);
  const other=card(3);const rates=matchTariffs([buy,other],original,'buy');assert.throws(()=>applyTariffs([buy,other],original,'buy',rates.matches.map(rate=>rate.key)),/only one rate/);
  buy.version=2;buy.values.lines.Charges[0].Slabs[0].Rate=11;const newKey=matchTariffs([buy],result.values,'buy').matches[0].key;result=applyTariffs([buy],result.values,'buy',[newKey]);assert.equal(result.values.lines.Charges.length,2);assert.equal(result.values.lines.Charges[1]['Cost Rate per Unit'],11);assert.equal(result.values.lines.Charges[1]['Sell Rate per Unit'],20.5);
});

test('tariff source editor and booking fetch controls are visible without fabricating totals',async()=>{
  const catalog=JSON.parse(readFileSync(new URL('../public/catalog.json',import.meta.url),'utf8'));
  const ctx={model:'charges_tariff',def:catalog.models.charges_tariff,catalog,user:{name:'Local User'},draft:card().values,edit:true,tab:'Charges',refs:{},render:()=>{}};
  let html=renderForm(ctx);assert.ok(html.includes('data-action="tariff-add"'));assert.ok(!html.includes('data-total="Estimated Total Cost"'));
  Object.assign(ctx,{model:'bookings',def:catalog.models.bookings,draft:booking()});html=renderForm(ctx);assert.ok(html.includes('data-action="tariff-buy"'));assert.ok(html.includes('data-action="tariff-sell"'));
  const original=globalThis.document;globalThis.document={querySelector:()=>null};let modal;
  Object.assign(ctx,{model:'charges_tariff',def:catalog.models.charges_tariff,draft:{lines:{Charges:[]}},modal:(...args)=>{modal=args;}});
  try {
    await tariffAction('tariff-add',{dataset:{}},ctx);assert.equal(modal[0],'Create Tariff Line');assert.equal(modal[3],'Save & Close');assert.ok(modal[1].includes('Tariff rate rows'));assert.equal(ctx.draft.lines.Charges.length,0);
    await modal[2]({elements:{namedItem:name=>({value:{Charges:'Local handling','Measurement Type':'Per Shipment','Tariff Base':'Normal'}[name]})},querySelectorAll:()=>[]});assert.equal(ctx.draft.lines.Charges.length,1);
  } finally {globalThis.document=original;}
});

test('HTTP tariff selection is authenticated, validated, server-priced, draft-only and repeatable',async()=>{
  const catalog=JSON.parse(readFileSync(new URL('../public/catalog.json',import.meta.url),'utf8'));
  const app=createApp({dbPath:':memory:',catalog,adminPassword:'local-tariff-test'});await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${app.server.address().port}`;let cookie='',csrf='';
  async function request(path,body,method='POST'){const response=await fetch(base+path,{method,headers:{cookie,'x-csrf-token':csrf,'content-type':'application/json'},...(body ? {body:JSON.stringify(body)} : {})});return {status:response.status,data:await response.json(),response};}
  try {
    assert.equal((await request('/api/tariffs/match',{kind:'buy',values:booking()})).status,401);
    const login=await request('/api/login',{email:'admin@cargo.local',password:'local-tariff-test'});cookie=login.response.headers.get('set-cookie').split(';')[0];csrf=login.data.csrf;
    const values=card().values;const created=await request('/api/records/charges_tariff',{values});assert.equal(created.status,201,JSON.stringify(created.data));
    let matched=await request('/api/tariffs/match',{kind:'buy',values:booking()});assert.equal(matched.data.matches.length,0);
    const approved=await request(`/api/records/charges_tariff/${created.data.id}/transition`,{version:created.data.version,state:'Approved'});assert.equal(approved.status,200,JSON.stringify(approved.data));
    matched=await request('/api/tariffs/match',{kind:'buy',values:booking()});assert.equal(matched.status,200);assert.equal(matched.data.matches.length,1);
    const selection=[matched.data.matches[0].key];let applied=await request('/api/tariffs/apply',{kind:'buy',values:booking(),selection,rate:9999});assert.equal(applied.status,200);assert.equal(applied.data.values.lines.Charges[1]['Cost Rate per Unit'],10.25);assert.equal(applied.data.values['Estimated Total Cost'],27.5);
    applied=await request('/api/tariffs/apply',{kind:'buy',values:applied.data.values,selection});assert.equal(applied.data.values.lines.Charges.length,2);
    assert.equal((await request('/api/records/bookings',null,'GET')).data.total,0);
    assert.equal((await request('/api/tariffs/apply',{kind:'buy',values:{...booking(),Currency:'USD'},selection})).status,409);
    assert.equal((await request('/api/records/charges_tariff',{values:{...values,lines:{Charges:[{Charges:'Empty','Measurement Type':'Per Shipment','Tariff Base':'Normal',Slabs:[{Rate:-10}]}]}}})).status,422);
  } finally {await app.close();}
});

test('bulk job assignment previews supported charges and applies the batch atomically',async()=>{
  const catalog=JSON.parse(readFileSync(new URL('../public/catalog.json',import.meta.url),'utf8'));
  const app=createApp({dbPath:':memory:',catalog,adminPassword:'local-tariff-test'});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${app.server.address().port}`;
  try {
    const login=await fetch(base+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'admin@cargo.local',password:'local-tariff-test'})});
    const headers={cookie:login.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await login.json()).csrf,'content-type':'application/json'};
    async function api(path,body) {
      const response=await fetch(base+path,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
      return {status:response.status,data:await response.json()};
    }
    const {data:tariff}=await api('/api/records/charges_tariff',{values:card().values});
    assert.equal((await api(`/api/records/charges_tariff/${tariff.id}/transition`,{version:tariff.version,state:'Approved'})).status,200);
    const values={...booking(),Vessel:'MV Local','Voyage No':'A1','Job Date':'2026-11-23','Port Of Loading':'PKKHI','Port Of Discharge':'AEJEA'};
    delete values['Origin Port'];
    delete values['Destination Port'];
    values.lines['Container Detail']=[{Container:'LOCAL1','Size/Type':'40HC',Commodity:'Coffee'}];
    const jobIds=[];
    for(const voyage of ['A1','A1','A2']) {
      const created=await api('/api/records/export_jobs',{values:{...values,'Voyage No':voyage}});
      assert.equal(created.status,201,JSON.stringify(created.data));
      jobIds.push(created.data.id);
    }
    const filters={shipment:'Export',vessel:'MV Local',voyage:'A1',kind:'buy',tariffId:tariff.id};
    const {data:preview}=await api('/api/charge-assignment/preview',filters);
    assert.deepEqual(preview.jobs.length,2);
    assert.ok(preview.jobs.every(job=>job.matches[0]?.quantity===1),JSON.stringify(preview.jobs));
    const jobs=preview.jobs.map(job=>({id:job.id,version:job.version,rates:[job.matches[0].key]}));
    const invalid=await api('/api/charge-assignment/apply',{...filters,tariffVersion:preview.tariffVersion,jobs:[jobs[0],{...jobs[1],version:888}]});
    assert.equal(invalid.status,409);
    assert.equal((await api(`/api/records/export_jobs/${jobs[0].id}`)).data.values.lines.Charges.length,1);
    const applied=await api('/api/charge-assignment/apply',{...filters,tariffVersion:preview.tariffVersion,jobs});
    assert.deepEqual(applied,{status:200,data:{changed:2,applied:2}});
    const job=(await api(`/api/records/export_jobs/${jobs[0].id}`)).data;
    assert.equal(job.values.lines.Charges.length,2);
    assert.equal(job.values['Estimated Total Cost'],17.25);
    const {data:again}=await api('/api/charge-assignment/preview',filters);
    const repeated=await api('/api/charge-assignment/apply',{...filters,tariffVersion:again.tariffVersion,jobs:again.jobs.map(job=>({id:job.id,version:job.version,rates:[job.matches[0].key]}))});
    assert.equal(repeated.data.changed,0);
    assert.equal((await api(`/api/records/export_jobs/${jobIds[2]}`)).data.values.lines.Charges.length,1);
    assert.equal((await api('/api/charge-assignment/preview',{...filters,principal:true})).status,422);
  } finally {await app.close();}
});

test('job charge screens preserve the opposite side and save checked tariff rates',async()=>{
  const catalog=JSON.parse(readFileSync(new URL('../public/catalog.json',import.meta.url),'utf8'));
  const app=createApp({dbPath:':memory:',catalog,adminPassword:'local-tariff-test'});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${app.server.address().port}`;
  try {
    const login=await fetch(base+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'admin@cargo.local',password:'local-tariff-test'})});
    const headers={cookie:login.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await login.json()).csrf,'content-type':'application/json'};
    async function request(path,method='GET',body) {
      const response=await fetch(base+path,{headers,method,body:JSON.stringify(body)});
      return {status:response.status,data:await response.json()};
    }
    const values={...booking(),'Port Of Loading':'PKKHI','Port Of Discharge':'AEJEA','Job Date':'2026-11-23'};
    const created=await request('/api/records/export_jobs','POST',{values});
    assert.equal(created.status,201,JSON.stringify(created.data));
    const root=`/api/job-charges/export_jobs/${created.data.id}`;
    const revenue=await request(root+'/revenue');
    assert.equal(revenue.data.rows[0].values.Amount,9);
    const fields={'Charge Details':'Handling','Charge Description':'Manual handling',Customer:'Synthetic Customer','PP/CC':'PPX','Measurement Basis':'Per Shipment','No of Units':2,Currency:'PKR','Rate per Unit':19.25};
    const saved=await request(root+'/revenue','PUT',{index:0,version:created.data.version,fields});
    assert.equal(saved.status,200,JSON.stringify(saved.data));
    assert.equal(saved.data.rows[0].values['Amount(Home Currency)'],38.5);
    assert.equal(saved.data.record.values['Estimated Total Cost'],7);
    assert.equal(saved.data.record.values['Estimated Total Revenue'],38.5);
    assert.equal((await request(root+'/cost','PUT',{index:null,version:created.data.version,fields})).status,409);
    assert.equal((await request(root+'/revenue','PUT',{index:null,version:saved.data.record.version,fields:{...fields,Currency:'USD'}})).status,422);

    const {data:tariff}=await request('/api/records/charges_tariff','POST',{values:card().values});
    assert.equal((await request(`/api/records/charges_tariff/${tariff.id}/transition`,'POST',{version:tariff.version,state:'Approved'})).status,200);
    const fetched=await request(root+'/cost/tariff');
    assert.equal(fetched.status,200,JSON.stringify(fetched.data));
    assert.equal(fetched.data.matches[0].rate,10.25);
    const selection=[fetched.data.matches[0].key];
    const applied=await request(root+'/cost/tariff','PUT',{version:fetched.data.version,selection});
    assert.equal(applied.status,200,JSON.stringify(applied.data));
    assert.deepEqual(applied.data.rows.map(row=>row.values.Amount),[7,20.5]);
    assert.equal(applied.data.record.values['Estimated Total Revenue'],38.5);
    const repeated=await request(root+'/cost/tariff','PUT',{version:applied.data.record.version,selection});
    assert.equal(repeated.data.record.version,applied.data.record.version);

    const imported=await request('/api/records/import_jobs','POST',{values:{...values,Responsible:'Synthetic User','Shipment Type':'[IMP] Import'}});
    assert.equal(imported.status,201,JSON.stringify(imported.data));
    const importCost=await request(`/api/job-charges/import_jobs/${imported.data.id}/cost`,'PUT',
      {index:null,version:imported.data.version,fields:{...fields,Vendor:'Synthetic Vendor'}});
    assert.equal(importCost.status,200,JSON.stringify(importCost.data));
    assert.equal(importCost.data.rows.at(-1).values.Vendor,'Synthetic Vendor');
    assert.equal(importCost.data.record.values['Estimated Total Revenue'],9);
  } finally {await app.close();}
});
