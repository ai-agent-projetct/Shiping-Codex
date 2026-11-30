import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.mjs';

test('operation report endpoint authenticates, exports honest CSV and rejects unsupported business exports',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'cargo-operation-report-'));
  const app=createApp({dbPath:join(directory,'test.sqlite'),dataDir:directory,publicDir:directory,catalog:{models:{}},adminPassword:'test-operation-password'});
  const insert=app.db.prepare('INSERT INTO records(model,number,state,data,created_at,updated_at) VALUES(?,?,?,?,?,?)');
  for(const [id,model] of [[1,'export_jobs'],[2,'import_jobs']])insert.run(model,'LOCAL-'+id,'Created',JSON.stringify({'Job Date':'2026-01-01','Sailing Date':'2026-01-02'}),'2026-01-01','2026-01-01');
  insert.run('bookings','PB-LOCAL','Approved',JSON.stringify({Date:'2026-01-02','CRO No':'CRO-LOCAL',Customer:'Local Cargo'}),'2026-01-02','2026-01-02');
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${app.server.address().port}`;
  try {
    assert.equal((await fetch(base+'/api/operation-reports/operation')).status,401);
    const login=await fetch(base+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'admin@cargo.local',password:'test-operation-password'})});
    const headers={cookie:login.headers.get('set-cookie').split(';')[0]};
    const response=await fetch(base+'/api/operation-reports/operation?reportType=Job%20List',{headers});
    const report=await response.json();assert.equal(response.status,200);assert.equal(report.total,2);
    const csv=await fetch(base+'/api/operation-reports/operation?reportType=Job%20List&format=csv',{headers});
    assert.equal(csv.status,200);assert.match(csv.headers.get('content-type'),/^text\/csv/);assert.match(csv.headers.get('content-disposition'),/local_operation\.csv/);assert.equal((await csv.text()).split('\r\n').length,3);
    assert.equal((await fetch(base+'/api/operation-reports/operation?reportType=DO%20Status&format=csv',{headers})).status,422);
    const soa=await fetch(base+'/api/operation-reports/principal_soa',{headers});assert.equal((await soa.json()).implemented,false);
    const cro=await fetch(base+'/api/operation-reports/cro?from=2026-01-02&format=csv',{headers});
    assert.equal(cro.status,200);
    assert.match(cro.headers.get('content-disposition'),/local_cro\.csv/);
    assert.match(await cro.text(),/CRO-LOCAL/);
    assert.equal((await fetch(base+'/api/operation-reports/operation?from=bad-date',{headers})).status,422);
  } finally {await app.close();rmSync(directory,{recursive:true,force:true});}
});
