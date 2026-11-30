import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.mjs';

test('bank imports are atomic, reconcile one posted line per transaction and respect the posting lock',async()=>{
  const app=createApp({dbPath:':memory:',adminPassword:'test-statement-password'});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${app.server.address().port}`;
  const headers={'content-type':'application/json'};
  const request=async(path,method='GET',body)=>{
    const response=await fetch(base+path,{method,headers,body:JSON.stringify(body)});
    return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  };
  const create=async(model,values)=>{
    const result=await request('/api/records/'+model,'POST',{values});
    assert.equal(result.status,201,JSON.stringify(result.data));
    return result.data;
  };
  try {
    const login=await request('/api/login','POST',{email:'admin@cargo.local',password:'test-statement-password'});
    headers.cookie=login.cookie;headers['x-csrf-token']=login.data.csrf;
    const journal=await create('journals',{'Journal Name':'QA Bank',Type:'Bank',Company:'QA Shipping',Currency:'USD','Short Code':'QA'});
    const mapping=await create('statement_sheet_mappings',{Name:'QA Statement','Timestamp Format':'YYYY-MM-DD','Timestamp Column':'date','Unique transaction ID column':'id','Amount Column':'amount','Description Column':'description'});
    const bank=await create('add_a_bank_account',{'Account Number':'001234','Account Holder':'QA Shipping',Bank:'QA Bank',Journal:'QA Bank'});
    assert.equal(bank.model,'bank_accounts');
    assert.equal(bank.values['Journal ID'],journal.id);
    assert.equal(bank.values.Currency,'USD');
    const vendor=await create('contacts',{Name:'QA Vendor','Party Types':'Vendor'});
    const principal=await create('principals',{Name:'QA Principal'});
    assert.equal(principal.model,'contacts');
    const principalRows=await request('/api/records/principals');
    assert.deepEqual(principalRows.data.records.map(row=>row.id),[principal.id]);
    assert.equal((await request('/api/records/principals/'+vendor.id)).status,404);
    const lock=await create('lock_dates',{'Journal Entry Lock Date':'2026-11-24'});
    assert.equal((await request('/api/records/lock_dates','POST',{values:{}})).status,409);
    const payment=await create('payments',{Customer:'Test Customer',Date:'2026-11-24',Currency:'USD',Journal:'QA Bank','Payment Type':'Receive','Payment Method':'Manual',Amount:'12.34'});
    const post=()=>request('/api/records/payments/'+payment.id+'/transition','POST',{version:payment.version,state:'Posted'});
    assert.match((await post()).data.error,/Posting is locked/);
    assert.equal((await request('/api/records/lock_dates/'+lock.id,'PUT',{version:lock.version,values:{'Journal Entry Lock Date':'2026-11-23'}})).status,200);
    const posted=await post();
    assert.equal(posted.status,200,JSON.stringify(posted.data));
    const statement={journalId:journal.id,journalVersion:journal.version,mappingId:mapping.id,mappingVersion:mapping.version,csv:'date,id,amount,description\n2026-11-24,QA-1,12.34,Receipt\n2026-11-24,QA-2,12.34,Receipt two'};
    const api='/api/bank-statements';
    assert.equal((await request(api+'/import','POST',{...statement,csv:statement.csv+'\n2026-11-31,ERR,50,Invalid date'})).status,422);
    assert.equal((await request(api+'/lines')).data.total,0);
    assert.equal((await request(api+'/preview','POST',statement)).data.total,2);
    assert.deepEqual((await request(api+'/import','POST',statement)).data,{imported:2,skipped:0});
    assert.deepEqual((await request(api+'/import','POST',statement)).data,{imported:0,skipped:2});
    assert.equal((await request(api+'/import','POST',{...statement,csv:statement.csv.replace('12.34','12.35')})).status,409);
    const lines=(await request(api+'/lines')).data.rows;
    const endpoint=id=>api+'/lines/'+id;
    const candidate=(await request(endpoint(lines[0].id)+'/candidates')).data.candidates[0];
    assert.equal(candidate.recordId,posted.data.id);
    assert.equal((await request(endpoint(lines[0].id)+'/match','POST',candidate)).status,200);
    assert.equal((await request(endpoint(lines[1].id)+'/match','POST',candidate)).status,409);
    assert.equal((await request(api+'/lines?matched=1')).data.total,1);
    const bankJournal=(await request('/api/financial-reports/journal_bank_cash')).data;
    assert.equal(bankJournal.rows[0]['Matching #'],'BANK-'+lines[0].id);
    assert.equal((await request(endpoint(lines[0].id)+'/undo','POST',candidate)).status,200);
    assert.equal((await request(api+'/lines?matched=1')).data.total,0);
  } finally {await app.close();}
});

test('opening balances edit the same chart account and leave the posted ledger untouched',async()=>{
  const app=createApp({dbPath:':memory:',adminPassword:'test-opening-password'});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${app.server.address().port}`;
  const chart='/api/records/chart_of_accounts',opening='/api/records/opening_balance_of_chart_of_account';
  const headers={'content-type':'application/json'};
  const request=(path,method='GET',body)=>fetch(base+path,{method,headers,body:JSON.stringify(body)});
  try {
    const login=await request('/api/login','POST',{email:'admin@cargo.local',password:'test-opening-password'});
    headers.cookie=login.headers.get('set-cookie').split(';')[0];
    headers['x-csrf-token']=(await login.json()).csrf;
    const values={Code:'001','Account Name':'Opening test cash',Type:'Bank and Cash',Company:'Test Company','Account Currency':'PKR','Opening Debit':'56.70'};
    const created=await request(opening,'POST',{values});
    assert.equal(created.status,201);
    const account=await created.json();
    assert.equal(account.model,'chart_of_accounts');
    const listed=await (await request(opening)).json();
    assert.equal(listed.total,1);
    assert.equal(listed.records[0].id,account.id);
    const bad=await request(opening+'/'+account.id,'PUT',{version:account.version,values:{...values,'Opening Credit':1}});
    assert.equal(bad.status,422);
    const changed=await request(opening+'/'+account.id,'PUT',{version:account.version,values:{...values,'Opening Debit':'49.35'}});
    assert.equal(changed.status,200);
    const saved=await (await request(chart+'/'+account.id)).json();
    assert.equal(saved.values['Opening Debit'],49.35);
    assert.equal(saved.values['Account Currency'],'PKR');
    assert.equal((await request(opening+'/'+account.id,'PUT',{version:account.version,values})).status,409);
    const csv=await request(opening+'/export');
    assert.match(await csv.text(),/"Opening Debit","Opening Credit","Company"[\s\S]*"49.35","0","Test Company"/);
    const ledger=await (await request('/api/financial-reports/trial_balance')).json();
    assert.equal(ledger.total,0);
  } finally {await app.close();}
});

test('financial report API authenticates, pages the full ledger and exports all filtered rows',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'cargo-financial-report-'));
  const app=createApp({dbPath:join(directory,'test.sqlite'),dataDir:directory,publicDir:directory,catalog:{models:{}},adminPassword:'test-report-password'});
  const insert=app.db.prepare('INSERT INTO records(model,number,state,data,created_at,updated_at) VALUES(?,?,?,?,?,?)');
  for(let i=1;i<=105;i++)insert.run('invoices','INV-'+i,'Posted',JSON.stringify({Date:'2026-01-01',Currency:'USD',Customer:'Demo',lines:{'Journal Items':[{Account:'Receivable',Debit:1,Credit:0,AccountType:'receivable'},{Account:'Revenue',Debit:0,Credit:1,AccountType:'revenue'}]}}),'2026-01-01','2026-01-01');
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${app.server.address().port}`;
  try {
    assert.equal((await fetch(base+'/api/financial-reports/general_ledger')).status,401);
    const login=await fetch(base+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'admin@cargo.local',password:'test-report-password'})});
    const headers={cookie:login.headers.get('set-cookie').split(';')[0]};
    const response=await fetch(base+'/api/financial-reports/general_ledger?account=Receivable&page=2&limit=80',{headers});
    const report=await response.json();
    assert.equal(response.status,200);
    assert.equal(report.total,105);
    assert.equal(report.rows.length,25);
    assert.equal(report.rows.at(-1).Balance,105);
    const exported=await fetch(base+'/api/financial-reports/general_ledger?account=Receivable&format=csv',{headers});
    assert.equal(exported.status,200);
    assert.match(exported.headers.get('content-disposition'),/attachment/);
    assert.equal((await exported.text()).split('\r\n').length,106);
    assert.equal((await fetch(base+'/api/financial-reports/general_ledger?from=bad-date',{headers})).status,422);
  } finally {await app.close();rmSync(directory,{recursive:true,force:true});}
});
