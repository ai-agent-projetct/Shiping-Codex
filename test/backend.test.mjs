import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, calculate } from '../server.mjs';

test('money is recomputed from decimal prices and rejects invalid input',()=>{
  const result=calculate({lines:{Charges:[{'No of Units':'3','Cost Rate per Unit':'0.10','Sell Rate per Unit':'0.20'}],'Invoice Lines':[{Quantity:3,Price:'0.10','Tax %':5}]}});
  assert.equal(result['Estimated Total Cost'],0.30);
  assert.equal(result['Estimated Total Revenue'],0.60);
  assert.equal(result.Total,0.32);
  assert.equal(result.Tax,0.02);
  assert.throws(()=>calculate({lines:{Charges:[{'No of Units':-1}]}}),/non-negative/);
  assert.throws(()=>calculate({lines:{'Invoice Lines':[{Quantity:1,Price:'not a price'}]}}),/non-negative/);
  assert.throws(()=>calculate({lines:{'Invoice Lines':[{Quantity:1000000,Price:1000000000}]}}),/precision/);
  assert.throws(()=>calculate({Currency:'PKR',lines:{'Repair Job':[{Quantity:1,'Unit Price':10,Currency:'USD'}]}}),/currency must match/);
});

test('authenticated records, transitions, audit, imports and accounting work together',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'cargo-backend-'));
  const catalog={models:{
    bookings:{title:'Pre Booking',prefix:'PB',states:['Draft','CRO Generated','Approved','Cancelled'],required:['Customer'],columns:['Customer'],transitions:{Draft:['CRO Generated','Cancelled'],'CRO Generated':['Approved']}},
    export_jobs:{title:'Export Job',prefix:'SEA-E-FCL',states:['Created','Cancelled'],required:['Customer'],columns:['Customer','Shipment Date','State','House BL No']},
    invoices:{title:'Invoices',prefix:'INV',states:['Draft','Posted'],required:[],columns:['Customer','Total'],transitions:{Draft:['Posted']}},
    uninspected:{title:'Uninspected',coverage:'menu-only',states:[],required:[]}
  }};
  writeFileSync(join(directory,'index.html'),'<h1>Local ERP</h1>');
  const app=createApp({dbPath:join(directory,'test.sqlite'),dataDir:directory,publicDir:directory,catalog,adminPassword:'test-local-password'});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${app.server.address().port}`;
  let cookie='',csrf='';
  const request=async(path,method='GET',body,extra={})=>{
    const response=await fetch(base+path,{method,headers:{...(cookie ? {cookie} : {}),...(csrf ? {'x-csrf-token':csrf} : {}),...(body!==undefined ? {'content-type':'application/json'} : {}),...extra},...(body!==undefined ? {body:typeof body==='string' ? body : JSON.stringify(body)} : {})});
    const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}
    return {status:response.status,data,response};
  };
  try {
    await t.test('requires auth and safely serves local pages',async()=>{
      assert.equal((await request('/api/records/bookings')).status,401);
      assert.equal((await request('/api/session')).data.user,null);
      assert.equal((await request('/')).status,200);
      assert.equal((await request('/api/login','POST',{email:'admin@cargo.local',password:'wrong'})).status,401);
      assert.equal((await request('/api/login','POST',{email:'admin@cargo.local',password:'test-local-password'},{origin:'https://unrelated.example'})).status,403);
      const login=await request('/api/login','POST',{email:'admin@cargo.local',password:'test-local-password'});
      assert.equal(login.status,200);cookie=login.response.headers.get('set-cookie').split(';')[0];csrf=login.data.csrf;
      assert.equal((await request('/api/session')).data.user.email,'admin@cargo.local');
    });
    await t.test('requires CSRF, JSON and valid bodies',async()=>{
      assert.equal((await request('/api/records/bookings','POST',{values:{Customer:'Demo'}},{'x-csrf-token':''})).status,403);
      assert.equal((await request('/api/records/bookings','POST','{broken')).status,400);
      assert.equal((await request('/api/records/bookings','POST',{values:{}})).status,422);
      assert.equal((await request('/api/records/bookings','POST',{values:{Customer:'Demo',lines:{Charges:{bad:'shape'}}}})).status,422);
      assert.equal((await request('/api/records/bookings','POST','{"values":{"Customer":"Demo","__proto__":{"x":1}}}')).status,422);
      assert.equal((await request('/api/records/uninspected','POST',{values:{Name:'Invented'}})).status,422);
      assert.equal((await request('/api/records/__proto__')).status,404);
    });
    let booking;
    await t.test('saves complete data and prevents stale edits and invalid transitions',async()=>{
      const created=await request('/api/records/bookings','POST',{values:{Customer:'Demo Customer',Date:'2026-11-23','Shipment Job Type':'Liner Agency/NVOCC','Origin Port':'PKKHI','Destination Port':'AEJEA',lines:{Charges:[{'No of Units':2,'Cost Rate per Unit':'10.25','Sell Rate per Unit':'20.50'}],'Vessel Details':[{Vessel:'DEMO VESSEL',Carrier:'Demo Line','Voyage Number':'001'}]},'Estimated Total Revenue':9999}});
      assert.equal(created.status,201);booking=created.data;
      assert.equal(booking.values['Estimated Total Revenue'],41);
      assert.equal(booking.version,1);
      assert.equal((await request(`/api/records/bookings/${booking.id}`,'PUT',{values:booking.values,version:0})).status,409);
      assert.equal((await request(`/api/records/bookings/${booking.id}/transition`,'POST',{state:'Approved',version:1})).status,422);
      const updated=await request(`/api/records/bookings/${booking.id}`,'PUT',{values:{...booking.values,'Reference Number':'NEW'},version:1});
      assert.equal(updated.status,200);booking=updated.data;assert.equal(booking.version,2);
    });
    await t.test('filters records without interpreting wildcard or SQL fragments',async()=>{
      assert.equal((await request('/api/records/bookings?q=Demo')).data.total,1);
      assert.equal((await request('/api/records/bookings?q=%25')).data.total,0);
      assert.equal((await request('/api/records/bookings?q=%27%20OR%201%3D1--')).data.total,0);
      assert.equal((await request('/api/records/bookings?state=Approved')).data.total,0);
    });
    await t.test('booking conversion is atomic and idempotent',async()=>{
      booking=(await request(`/api/records/bookings/${booking.id}/transition`,'POST',{state:'CRO Generated',version:booking.version})).data;
      booking=(await request(`/api/records/bookings/${booking.id}/transition`,'POST',{state:'Approved',version:booking.version})).data;
      const converted=await request(`/api/records/bookings/${booking.id}/convert`,'POST',{version:booking.version});
      assert.equal(converted.status,201);assert.equal(converted.data.values['Pre Booking'],booking.number);
      assert.equal(converted.data.values['Job Date'],'2026-11-23');
      assert.equal(converted.data.values['Port Of Loading'],'PKKHI');
      assert.equal(converted.data.values.Vessel,'DEMO VESSEL');
      const repeated=await request(`/api/records/bookings/${booking.id}/convert`,'POST',{version:booking.version});
      assert.equal(repeated.status,200);assert.equal(repeated.data.id,converted.data.id);
      assert.equal((await request('/api/records/export_jobs')).data.total,1);
    });
    await t.test('custom conditions combine with OR and constrain the list and export',async()=>{
      const jobs='/api/records/export_jobs';
      const url=(conditions, suffix='', filters={})=>jobs+suffix+'?'+new URLSearchParams({...filters,conditions:JSON.stringify(conditions)});
      const notFound={field:'Customer',operator:'contains',value:'%'};
      const created={field:'State',operator:'eq',value:'Created'};
      const date={field:'Shipment Date',operator:'between',value:'2026-11-23',end:'2026-11-24'};

      assert.equal((await request(url([notFound]))).data.total,0);
      const matched=await request(url([notFound,created,date]));
      assert.equal(matched.data.total,1);
      assert.match((await request(url([notFound,created,date],'/export'))).data,new RegExp(matched.data.records[0].number));
      assert.equal((await request(url([notFound,created], '', {state:'Cancelled'}))).data.total,0);
      assert.equal((await request(url([date]))).data.total,1);
      assert.equal((await request(url([{...date,value:'2026-11-24'}]))).data.total,0);
      assert.equal((await request(url([{...date,end:'2026-11-22'}]))).status,422);
      assert.equal((await request(url([{field:'House BL No',operator:'unset'}]))).data.total,1);
      assert.equal((await request(url([{field:'Customer',operator:'excludes',value:'Demo'}]))).data.total,0);
      assert.equal((await request(url([{field:'Customer',operator:'eq',value:'demo customer'}]))).data.total,1);
      assert.equal((await request(url([{field:'Unlisted',operator:'eq',value:'x'}]))).status,422);
      assert.equal((await request(url([{...created,operator:'contains'}]))).status,422);
      assert.equal((await request(jobs+'?field=Shipment+Date&contains=2026-11')).data.total,1);
    });
    await t.test('job grouping counts all matching records and pages into a selected group',async()=>{
      const jobs='/api/records/export_jobs';
      const insert=app.db.prepare('INSERT INTO records(model,number,state,data,created_at,updated_at) VALUES(?,?,?,?,?,?)');
      const now='2026-11-26T12:00:00Z';
      insert.run('export_jobs','GROUP-A','Created',JSON.stringify({Customer:'Demo Customer','Voyage No':'001'}),now,now);
      insert.run('export_jobs','GROUP-B','Cancelled',JSON.stringify({Customer:'Demo Customer','Voyage Number':'002'}),now,now);
      insert.run('export_jobs','GROUP-C','Cancelled',JSON.stringify({Customer:'Other Customer'}),now,now);

      const grouped=await request(jobs+'?groupBy=State&limit=1&q=Demo+Customer&page=2');
      assert.equal(grouped.status,200);
      assert.equal(grouped.data.total,2);
      assert.deepEqual(grouped.data.records,[]);
      assert.deepEqual(grouped.data.groups,[{value:'Created',count:2}]);
      const page=await request(jobs+'?groupBy=State&groupValue=Created&limit=1&page=2');
      assert.equal(page.status,200);
      assert.equal(page.data.total,2);
      assert.equal(page.data.records[0].values['Pre Booking'],booking.number);

      const voyage=await request(jobs+'?groupBy=Voyage+Number');
      assert.deepEqual(voyage.data.groups,[{value:'',count:1},{value:'001',count:2},{value:'002',count:1}]);
      const sorted=await request(jobs+'?sort=Voyage+Number&direction=desc&limit=1');
      assert.equal(sorted.data.records[0].number,'GROUP-B');
      assert.equal((await request(jobs+'?groupBy=Unlisted')).status,422);
    });
    await t.test('notes and status changes have an audit trail',async()=>{
      assert.equal((await request(`/api/records/bookings/${booking.id}/note`,'POST',{body:'Inspect container before release'})).status,201);
      const events=(await request(`/api/records/bookings/${booking.id}/activity`)).data.activity;
      assert.ok(events.some(e=>e.kind==='note'));
      assert.ok(events.some(e=>e.kind==='status' && e.body==='Draft → CRO Generated'));
      assert.ok(events.some(e=>e.kind==='conversion'));
    });
    await t.test('attachments are authenticated, validated, persisted and downloaded safely',async()=>{
      const pdf=Buffer.from('%PDF-1.7\nDemonstration attachment\n%%EOF');
      const path=`/api/records/bookings/${booking.id}/attachments`;
      const saved=await request(path,'POST',{name:'inspection.pdf',type:'application/pdf',data:pdf.toString('base64')});
      assert.equal(saved.status,201);assert.equal(saved.data.size,pdf.length);
      const listed=await request(path);assert.equal(listed.data.attachments.length,1);
      const download=await fetch(base+`/api/attachments/${saved.data.id}/download`,{headers:{cookie}});
      assert.equal(download.status,200);assert.equal(download.headers.get('x-content-type-options'),'nosniff');assert.match(download.headers.get('content-disposition'),/^attachment;/);
      assert.deepEqual(Buffer.from(await download.arrayBuffer()),pdf);
      assert.equal((await fetch(base+`/api/attachments/${saved.data.id}/download`)).status,401);
      assert.equal((await request(path,'POST',{name:'unsafe.html',type:'text/html',data:Buffer.from('<script>alert(1)</script>').toString('base64')})).status,422);
      assert.equal((await request(path,'POST',{name:'fake.png',type:'image/png',data:pdf.toString('base64')})).status,422);
      assert.equal((await request(path,'POST',{name:'../bad.pdf',type:'application/pdf',data:pdf.toString('base64')})).status,422);
      assert.equal((await request(path,'POST',{name:'large.txt',type:'text/plain',data:Buffer.alloc(5*1024*1024+1,65).toString('base64')})).status,413);
      assert.equal((await request(path)).data.attachments.length,1);
    });
    await t.test('import is all-or-nothing and export neutralizes spreadsheet formulas',async()=>{
      const before=(await request('/api/records/bookings')).data.total;
      assert.equal((await request('/api/import/bookings','POST',{records:[{Customer:'Valid'},{}]})).status,422);
      assert.equal((await request('/api/records/bookings')).data.total,before);
      assert.equal((await request('/api/import/bookings','POST',{records:[{Customer:'=HYPERLINK("bad")'}]})).status,201);
      const csv=await request('/api/records/bookings/export');assert.equal(csv.status,200);assert.match(csv.data,/'=HYPERLINK/);
    });
    await t.test('invoice posting validates lines, balances journal, and locks posted documents',async()=>{
      const empty=(await request('/api/records/invoices','POST',{values:{Customer:'Demo Customer','Invoice Date':'2026-11-23'}})).data;
      assert.equal((await request(`/api/records/invoices/${empty.id}/transition`,'POST',{state:'Posted',version:empty.version})).status,422);
      const created=(await request('/api/records/invoices','POST',{values:{Customer:'Demo Customer','Invoice Date':'2026-11-23',lines:{'Invoice Lines':[{Product:'Ocean Freight',Quantity:3,Price:'0.10','Tax %':5}]},Total:99999}})).data;
      assert.equal(created.values.Total,0.32);
      const posted=await request(`/api/records/invoices/${created.id}/transition`,'POST',{state:'Posted',version:created.version});
      assert.equal(posted.status,200);
      const journal=posted.data.values.lines['Journal Items'];
      assert.equal(Math.round(journal.reduce((sum,row)=>sum+row.Debit-row.Credit,0)*100),0);
      assert.equal((await request(`/api/records/invoices/${created.id}`,'PUT',{values:posted.data.values,version:posted.data.version})).status,422);
      assert.equal((await request(`/api/records/invoices/${created.id}/archive`,'POST',{version:posted.data.version})).status,422);
      assert.equal((await request('/api/reports')).data.journals.find(group=>group.model==='invoices').postedTotal,0.32);
    });
    await t.test('archive is recoverable data and read-only; logout revokes session',async()=>{
      const record=(await request('/api/records/bookings','POST',{values:{Customer:'Archive Demo'}})).data;
      const result=await request(`/api/records/bookings/${record.id}/archive`,'POST',{version:record.version});assert.equal(result.status,200);assert.equal(result.data.archived,true);
      assert.equal((await request('/api/records/bookings?archived=1')).data.total,1);
      assert.equal((await request(`/api/records/bookings/${record.id}`,'PUT',{version:result.data.version,values:record.values})).status,409);
      assert.equal((await request('/api/logout','POST',{})).status,200);
      assert.equal((await request('/api/records/bookings')).status,401);
    });
  } finally {await app.close();rmSync(directory,{recursive:true,force:true});}
});
