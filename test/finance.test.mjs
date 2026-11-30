import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../server.mjs';
import { financeSpecs } from '../public/finance.mjs';

const source=JSON.parse(readFileSync(new URL('../evidence/source-forms.json',import.meta.url),'utf8'));
const sourceNames={invoices:'Invoices',bills:'Bills',refunds:'Refunds',credit_notes:'Credit Notes',receipts:'Receipts',vendor_receipts:'Vendor Receipts',payments:'Payments',vendor_payments:'Vendor Payments'};
const catalog={models:Object.fromEntries(Object.entries(financeSpecs).map(([model,spec])=>[model,{title:sourceNames[model],coverage:'form-observed',states:['Draft','Posted'],transitions:{Draft:['Posted'],Posted:['Draft']},defaults:{Currency:'PKR'},required:source[sourceNames[model]]?.required || [],tables:[{title:'Invoice Lines',columns:['Product','Quantity','Price','Taxes','Subtotal']}]}]))};
catalog.models.journals={title:'Journals',coverage:'form-observed',states:[],required:['Type','Company','Short Code']};
catalog.models.invoice_terms_condition={title:'Invoice Terms',coverage:'form-observed',states:['Draft','Posted'],transitions:{Draft:['Posted']},required:['Name']};

test('all captured finance document kinds post correct local sided entries, currencies and immutable records',async t=>{
  const app=createApp({dbPath:':memory:',catalog,adminPassword:'finance-tests-only'});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${app.server.address().port}`;let cookie='',csrf='';
  async function request(path,method='GET',body) {
    const response=await fetch(base+path,{method,headers:{cookie,'content-type':'application/json','x-csrf-token':csrf},...(body===undefined ? {} : {body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json(),response};
  }
  async function create(model,values) {const result=await request(`/api/records/${model}`,'POST',{values});assert.equal(result.status,201,JSON.stringify(result.data));return result.data;}
  async function post(record) {return request(`/api/records/${record.model}/${record.id}/transition`,'POST',{version:record.version,state:'Posted'});}
  try {
    const login=await request('/api/login','POST',{email:'admin@cargo.local',password:'finance-tests-only'});cookie=login.response.headers.get('set-cookie').split(';')[0];csrf=login.data.csrf;
    for(const [model,spec] of Object.entries(financeSpecs).filter(([,spec])=>!spec.payment)) await t.test(model,async()=>{
      const values={[spec.party]:'Local test party',[spec.date]:'2026-11-23','Accounting Date':'2026-11-24',Currency:'USD',Journal:'Local document journal',Total:99999,lines:{'Invoice Lines':[{Product:'Freight',Account:spec.party==='Vendor' ? 'Freight Expense' : 'Freight Sales',Quantity:2,Price:'10.15',Taxes:'5%'}],'Journal Items':[{Account:'Forged',Debit:99999,Credit:0}]}};
      const draft=await create(model,values);assert.equal(draft.state,'Draft');assert.equal(draft.values.Total,21.32);assert.deepEqual(draft.values.lines['Journal Items'],[]);
      const result=await post(draft);assert.equal(result.status,200,JSON.stringify(result.data));const posted=result.data,journal=posted.values.lines['Journal Items'];
      assert.equal(posted.values.Currency,'USD');assert.ok(journal.every(row=>row.Currency==='USD' && row.Date==='2026-11-24'));assert.equal(Math.round(journal.reduce((sum,row)=>sum+row.Debit-row.Credit,0)*100),0);
      const settlement=journal.find(row=>row.AccountType=== (spec.party==='Vendor' ? 'payable' : 'receivable'));
      const expectedDebit=['invoices','receipts','refunds'].includes(model);assert.equal(settlement.Debit,expectedDebit ? 21.32 : 0);assert.equal(settlement.Credit,expectedDebit ? 0 : 21.32);assert.equal(settlement.Partner,'Local test party');
      assert.ok(journal.filter(row=>!['receivable','payable'].includes(row.AccountType)).every(row=>!row.Partner));
      assert.equal((await request(`/api/records/${model}/${posted.id}`,'PUT',{version:posted.version,values:posted.values})).status,422);
      assert.equal((await request(`/api/records/${model}/${posted.id}/archive`,'POST',{version:posted.version})).status,422);
      assert.equal((await request(`/api/records/${model}/${posted.id}/transition`,'POST',{version:posted.version,state:'Draft'})).status,422);
    });
    const journal=await create('journals',{'Journal Name':'Local Cash',Type:'Cash',Company:'Local Company','Short Code':'CASH',Currency:'USD','Default Account':'Cash on Hand'});
    for(const model of ['payments','vendor_payments'])for(const direction of ['Send','Receive'])await t.test(`${model} ${direction}`,async()=>{
      const spec=financeSpecs[model],draft=await create(model,{[spec.party]:'Local counterparty',Date:'2026-11-23','Payment Type':direction,'Payment Method':'Manual',Journal:journal.values['Journal Name'],Currency:'USD',Amount:'12.34','Balance Amount':99999,Total:88888});
      assert.equal(draft.values.Total,12.34);const result=await post(draft);assert.equal(result.status,200,JSON.stringify(result.data));const ledger=result.data.values.lines['Journal Items'];
      const cash=ledger.find(row=>row.AccountType==='cash'),settlement=ledger.find(row=>row.AccountType=== (spec.party==='Vendor' ? 'payable' : 'receivable'));
      assert.equal(cash.Account,'Cash on Hand');assert.equal(cash.Debit,direction==='Receive' ? 12.34 : 0);assert.equal(cash.Credit,direction==='Send' ? 12.34 : 0);assert.equal(settlement.Debit,cash.Credit);assert.equal(settlement.Credit,cash.Debit);assert.ok(ledger.every(row=>row.Currency==='USD'));assert.equal(result.data.values['Payment Status'],undefined);
      assert.equal((await request(`/api/records/${model}/${draft.id}`,'PUT',{values:draft.values,version:result.data.version})).status,422);
    });
    await t.test('payment guards reject unsupported methods, transfers, withholding, account and currency errors',async()=>{
      const baseValues={Customer:'Local customer',Date:'2026-11-23','Payment Type':'Receive','Payment Method':'Manual',Journal:'Local Cash',Currency:'USD',Amount:10};
      await create('journals',{'Journal Name':'Local Sales',Type:'Sales',Company:'Local Company','Short Code':'SALE',Currency:'USD'});
      for(const override of [{Journal:'Unknown'},{Journal:'Local Sales'},{'Payment Method':'Wire'},{'Internal Transfer':true},{'Withholding Tax':5},{Currency:'PKR'},{Amount:0},{'Payment Type':'Other'}]) {
        const draft=await create('payments',{...baseValues,...override});const result=await post(draft);assert.equal(result.status,422,JSON.stringify(override));
        const saved=(await request(`/api/records/payments/${draft.id}`)).data;assert.equal(saved.state,'Draft');assert.deepEqual(saved.values.lines['Journal Items'],[]);
      }
      assert.equal((await request('/api/records/payments','POST',{values:{...baseValues,Amount:-1}})).status,422);
      assert.equal((await request('/api/records/invoices','POST',{values:{Customer:'Local customer','Invoice Date':'2026-11-23',lines:{'Invoice Lines':[{Quantity:1,Price:10,Taxes:'Unknown named tax'}]}}})).status,422);
    });
    await t.test('finance-like master names do not trigger document posting or lock rules',async()=>{
      const master=await create('invoice_terms_condition',{Name:'Local terms'});const posted=await post(master);assert.equal(posted.status,200);assert.equal(posted.data.values.lines,undefined);
      assert.equal((await request(`/api/records/invoice_terms_condition/${master.id}`,'PUT',{version:posted.data.version,values:{Name:'Updated terms'}})).status,200);
    });
  } finally {await app.close();}
});
