import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.mjs';

test('actual catalog booking workflow creates one complete job with source field mappings',async()=>{
  const catalog=JSON.parse(readFileSync(new URL('../public/catalog.json',import.meta.url),'utf8'));
  const directory=mkdtempSync(join(tmpdir(),'cargo-conversion-'));
  const app=createApp({dbPath:join(directory,'test.sqlite'),dataDir:directory,catalog,adminPassword:'conversion-test-password'});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${app.server.address().port}`;
  let cookie='',csrf='';
  async function request(path,method='GET',body) {
    const response=await fetch(base+path,{method,headers:{cookie,'x-csrf-token':csrf,'content-type':'application/json'},...(body ? {body:JSON.stringify(body)} : {})});
    return {status:response.status,body:await response.json(),response};
  }
  try {
    const login=await request('/api/login','POST',{email:'admin@cargo.local',password:'conversion-test-password'});
    cookie=login.response.headers.get('set-cookie').split(';')[0];csrf=login.body.csrf;
    const values={...catalog.models.bookings.defaults,Customer:'Local demo customer','Booking Approver':'Local user','Origin Country':'Pakistan',Origin:'Karachi','Origin Port':'PKKHI',Incoterms:'CFR','Destination Country':'United Arab Emirates',Destination:'Jebel Ali','Destination Port':'AEJEA',Date:'2026-11-23',Address:'Local demo address',lines:{Parties:[{'Party Type':'Shipper',Party:'Demo shipper'}],'Container Details':[{'Container Number':'DEMO1234567','Container Type':'40HC','Seal Number':'SEAL-001',Commodity:'Textiles'}],'Vessel Details':[{Vessel:'DEMO VESSEL',Carrier:'DEMO LINE','Voyage Number':'001'}]}};
    const created=await request('/api/records/bookings','POST',{values});assert.equal(created.status,201,JSON.stringify(created.body));let booking=created.body;
    for(const state of ['CRO Generated','To Approve','Approved']) {
      const changed=await request(`/api/records/bookings/${booking.id}/transition`,'POST',{state,version:booking.version});assert.equal(changed.status,200,JSON.stringify(changed.body));booking=changed.body;
    }
    assert.equal(booking.values['CRO No'],`CRO-${booking.number}`);
    const [first,second]=await Promise.all([request(`/api/records/bookings/${booking.id}/convert`,'POST',{version:booking.version}),request(`/api/records/bookings/${booking.id}/convert`,'POST',{version:booking.version})]);
    assert.deepEqual([first.status,second.status].sort(),[200,201]);
    assert.equal(first.body.id,second.body.id);
    const job=first.body;assert.equal(job.model,'export_jobs');assert.equal(job.values['Job Date'],'2026-11-23');assert.equal(job.values['Job Type'],'Liner Agency/NVOCC');assert.equal(job.values['Port Of Loading'],'PKKHI');assert.equal(job.values['Port Of Discharge'],'AEJEA');assert.equal(job.values.Vessel,'DEMO VESSEL');assert.equal(job.values['Shipping Line'],'DEMO LINE');assert.equal(job.values['Voyage No'],'001');assert.equal(job.values['Pre Booking'],booking.number);assert.equal(job.values['Pre Booking ID'],booking.id);assert.equal(job.values.Responsible,'Local user');
    assert.deepEqual(job.values.lines['Container Detail'],[{'Container Number':'DEMO1234567','Container Type':'40HC','Seal Number':'SEAL-001',Commodity:'Textiles',Container:'DEMO1234567','Size/Type':'40HC'}]);
    assert.equal(job.values.lines.Parties.find(row=>row['Party Type']==='Customer').Party,'Local demo customer');assert.ok(job.values.lines.Parties.some(row=>row['Party Type']==='Shipper'));
    assert.equal((await request('/api/records/export_jobs')).body.total,1);
    const saved=(await request(`/api/records/bookings/${booking.id}`)).body;assert.equal(saved.version,booking.version+1);assert.equal(saved.values['Service Job ID'],job.id);
    const log=(await request(`/api/records/bookings/${booking.id}/activity`)).body.activity;assert.equal(log.filter(event=>event.kind==='conversion').length,1);
    const manualValues={...catalog.models.export_jobs.defaults,Origin:'Karachi',Destination:'Jebel Ali','Job Date':'2026-11-23','On Board Place':'Karachi','Place of Issue':'Karachi','MarksnNums':'HANDLE WITH CARE\nLOCAL DEMO','Is Insured':false,'Vessel Cut-Off Date':'2026-11-24','Gate in Cut-off':'2026-11-24','Place of Receipt':'Karachi','No of original copy':3,'Empty Job':false,lines:{Stamps:[{'SR. No.':1,Code:'DEMO','Stamp Date':'2026-11-23'}],Routing:[{Routing:'Sea leg','From Location':'Karachi','To Location':'Jebel Ali',ETD:'2026-11-24T09:00',ETA:'2026-11-26T09:00','Empty Container':true}], 'Milestones Tracking':[{'Event Type':'Departed',Place:'Karachi',EDT:'2026-11-24T09:00','Public Tracking Event':true}], 'T & C':[{'Document Type':'Bill of Lading','Terms & Conditions':'Local demo terms'}]}};
    const manual=await request('/api/records/export_jobs','POST',{values:manualValues});assert.equal(manual.status,201,JSON.stringify(manual.body));assert.equal(manual.body.values.Responsible,login.body.user.name);
    const reloaded=(await request(`/api/records/export_jobs/${manual.body.id}`)).body;assert.deepEqual(reloaded.values.lines,manualValues.lines);assert.equal(reloaded.values['MarksnNums'],manualValues.MarksnNums);
    for(const name of catalog.models.export_jobs.required) {
      const invalid=await request('/api/records/export_jobs','POST',{values:{...manualValues,Responsible:'Local user',[name]:''}});assert.equal(invalid.status,422,`required ${name}`);
    }
    for(const values of [{...manualValues,'No of original copy':1.5},{...manualValues,'Is Insured':'false'},{...manualValues,'Vessel Cut-Off Date':'2026-02-30'},{...manualValues,lines:{Routing:[{ETD:'bad date'}]}}]) {
      assert.equal((await request('/api/records/export_jobs','POST',{values})).status,422);
    }
  } finally {await app.close();assert.ok(directory.startsWith(join(tmpdir(),'cargo-conversion-')));rmSync(directory,{recursive:true,force:true});}
});
