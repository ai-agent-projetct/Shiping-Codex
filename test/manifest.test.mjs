import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, summarizeManifest } from '../server.mjs';
import { renderManifestJobs } from '../public/manifest.mjs';

test('manifest totals deduplicate identified containers and masters, with summary fallback', () => {
  const jobs = [
    {id:1,model:'export_jobs',values:{'House BL No':'H1','MBL No':'M1',lines:{'Container Detail':[{Container:'C1','Size/Type':'20GP'},{Container:'C2','Size/Type':'40HC'}]}}},
    {id:2,model:'import_jobs',values:{'House BL No':'H2','Master BL No':'M1',lines:{'Container Detail':[], 'Container Details':[{'Container Number':'C1','Container Type':'20GP'}]}}},
    {id:3,model:'consolidations',values:{'Master BL No':'M2',lines:{'Container Summary':[{'Container Type':'40GP',Count:3}]}}}
  ];
  assert.deepEqual(summarizeManifest(jobs),{'Total HBL':2,'Total MBL':2,'Total Container':5,'Total 20FT':1,'Total 40FT':4});
  assert.throws(() => summarizeManifest([{values:{lines:{'Container Summary':[{Count:1.5}]}}}]), /whole number/);
  assert.throws(() => summarizeManifest([{values:{lines:{'Container Summary':[{Count:-1}]}}}]), /non-negative/);
  const html = renderManifestJobs({record:{id:5},catalog:{models:{export_jobs:{title:'Export Job'}}},manifestData:{manifest:{id:5},jobs:[{...jobs[0],number:'<script>bad</script>'}],totals:summarizeManifest(jobs)}});
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(!html.includes('<script>'));
});

test('manifest job linking is atomic, version-safe and reversible', async () => {
  const directory = mkdtempSync(join(tmpdir(),'cargo-manifest-'));
  const catalog = {models:Object.fromEntries(['manifest','export_jobs','import_jobs','consolidations'].map(model=>[model,{title:model,states:[],required:[],coverage:'form-observed'}]))};
  const app = createApp({dbPath:join(directory,'test.sqlite'),dataDir:directory,publicDir:directory,catalog,adminPassword:'test-manifest-password'});
  const add = (model, values, archived=0) => Number(app.db.prepare('INSERT INTO records(model,number,state,data,archived,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(model,model+'-test','Draft',JSON.stringify(values),archived,'2026-11-23','2026-11-23').lastInsertRowid);
  const manifest = add('manifest',{'Tran #':'MH-1'}), other = add('manifest',{'Tran #':'MH-2'});
  const job = add('export_jobs',{'House BL No':'H1','MBL No':'M1',lines:{'Container Detail':[{Container:'C1','Size/Type':'20GP'}]}});
  const second = add('import_jobs',{'House BL No':'H2'}), third = add('consolidations',{});
  const archived = add('export_jobs',{},1);
  await new Promise(resolve => app.server.listen(0,'127.0.0.1',resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  let cookie='',csrf='';
  const request = async (path, body) => {
    const response = await fetch(base+path,{method:body ? 'POST' : 'GET',headers:{cookie,'x-csrf-token':csrf,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    return {status:response.status,data:await response.json(),response};
  };
  try {
    const login = await request('/api/login',{email:'admin@cargo.local',password:'test-manifest-password'});
    cookie=login.response.headers.get('set-cookie').split(';')[0];csrf=login.data.csrf;
    assert.equal((await request(`/api/records/manifest/${manifest}/jobs`)).data.jobs.length,0);
    const linked = await request(`/api/records/manifest/${manifest}/link-jobs`,{version:1,link:[{model:'export_jobs',id:job,version:1}]});
    assert.equal(linked.status,200);
    assert.equal(linked.data.manifest.version,2);
    assert.equal(linked.data.jobs[0].version,2);
    assert.equal(linked.data.totals['Total Container'],1);
    assert.equal(linked.data.jobs[0].values['Manifest ID'],manifest);
    assert.equal((await request(`/api/records/manifest/${other}/link-jobs`,{version:1,link:[{model:'export_jobs',id:job,version:2}]})).status,409);
    const failed = await request(`/api/records/manifest/${manifest}/link-jobs`,{version:2,link:[{model:'import_jobs',id:second,version:1},{model:'consolidations',id:third,version:0}]});
    assert.equal(failed.status,409);
    assert.equal((await request(`/api/records/import_jobs/${second}`)).data.version,1);
    assert.equal((await request(`/api/records/manifest/${manifest}/jobs`)).data.jobs.length,1);
    assert.equal((await request(`/api/records/manifest/${manifest}/link-jobs`,{version:2,link:[{model:'export_jobs',id:archived,version:1}]})).status,409);
    assert.equal((await request(`/api/records/manifest/${manifest}/link-jobs`,{version:2,unlink:[{model:'export_jobs',id:job,version:1}]})).status,409);
    const unlinked = await request(`/api/records/manifest/${manifest}/link-jobs`,{version:2,unlink:[{model:'export_jobs',id:job,version:2}]});
    assert.equal(unlinked.status,200);
    assert.equal(unlinked.data.jobs.length,0);
    assert.equal(unlinked.data.totals['Total HBL'],0);
    assert.equal((await request(`/api/records/export_jobs/${job}`)).data.values['Manifest ID'],undefined);
    assert.equal((await request(`/api/records/export_jobs/${job}`)).data.version,3);
  } finally { await app.close(); rmSync(directory,{recursive:true,force:true}); }
});
