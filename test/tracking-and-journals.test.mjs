import test from 'node:test';
import assert from 'node:assert/strict';
import { movementValues } from '../tracking.mjs';
import { postJournalEntry } from '../server.mjs';
import { installReferenceData,referenceChoices } from '../reference-data.mjs';
import { openDatabase } from '../db.mjs';
import { checklistDraft, validateInspection } from '../maintenance-workflow.mjs';
import { documentChoices, renderShippingDocument } from '../public/shipping-documents.mjs';
import { validateAccount } from '../accounting-accounts.mjs';

test('tracking uses the job parties, container, and original creation metadata',()=>{
  const job={model:'export_jobs',id:7,number:'JOB-7',values:{Vessel:'QA vessel',lines:{Parties:[{'Party Type':'Principal',Party:'Principal A'}],'Container Detail':[{Container:'QA1','Size/Type':'40HC'}]}}};
  const user={name:'Operator'};
  const input={'Container Number':'QA1','Activity Date':'2026-11-23',Activity:'Gate in','Current Location':'Terminal A','Created by':'wrong'};
  const saved=movementValues(input,job,null,user,null,'2026-11-23T00:00:00Z');
  assert.equal(saved['Container Size'],'40HC');
  assert.equal(saved['Service Job ID'],7);
  assert.equal(saved['Created by'],'Operator');
  assert.equal(movementValues(input,job,null,{name:'Other'},saved,'2026-12-01')['Created on'],saved['Created on']);
  assert.throws(()=>movementValues({...input,'Container Number':'UNKNOWN'},job,null,user),/registry/);
  assert.throws(()=>movementValues(input,{...job,values:{lines:{}}},null,user),/Principal/);
});

test('manual journals reject unequal debits, inconsistent currencies and invalid dates',()=>{
  const values={Journal:'General',Currency:'PKR','Accounting Date':'2026-11-23',lines:{'Journal Items':[{Account:'Cash',Debit:'0.10'},{Account:'Revenue',Credit:'0.10'}]}};
  assert.equal(postJournalEntry(values).Total,0.1);
  const copy=structuredClone(values);
  copy.lines['Journal Items'][1].Credit='0.12';
  assert.throws(()=>postJournalEntry(copy),/balance/);
  copy.lines['Journal Items'][1].Currency='USD';
  assert.throws(()=>postJournalEntry(copy),/currency/);
  assert.throws(()=>postJournalEntry({...values,'Accounting Date':'2026-02-31'}),/valid accounting date/);
});

test('seeding public references is idempotent and returns all country choices',()=>{
  const db=openDatabase(':memory:');
  try {
    installReferenceData(db);installReferenceData(db);
    const refs=referenceChoices(db,{countries:{},incoterms:{}});
    assert.equal(refs.countries.length,251);
    assert.equal(refs.incoterms.length,17);
    assert.ok(refs.countries.some(row=>row.values['Country Name']==='India'));
  } finally {db.close();}
});

test('loading a maintenance checklist preserves inspector results and skips duplicates',()=>{
  const items=[{Name:'Floor',Category:'Interior'},{Name:'Doors',Category:'Exterior'},{Name:'Floor',Category:'Interior'}];
  const prior={'Interior Inspection':[{'Checklist Detail':'Floor',OK:true,Remarks:'Clean'}]};
  const lines=checklistDraft('Inspection',items,prior);
  assert.equal(lines['Interior Inspection'].length,1);
  assert.equal(lines['Interior Inspection'][0].Remarks,'Clean');
  assert.equal(lines['Exterior Inspection'][0]['Checklist Detail'],'Doors');
  assert.deepEqual(checklistDraft('Inspection',items,lines),lines);
  lines['Interior Inspection'][0].Damaged=true;
  assert.throws(()=>validateInspection({lines}),/both OK and Damaged/);
});

test('shipping documents escape business fields and use linked jobs and container data',()=>{
  const booking={model:'bookings',number:'PB-1',state:'Approved',values:{Customer:'<test>',lines:{'Container Details':[{'Container Number':'CON-1','Container Type':'40HC'}]}}};
  const release=renderShippingDocument(booking,'cro');
  assert.match(release,/CRO-PB-1/);
  assert.match(release,/&lt;test&gt;/);
  assert.match(release,/CON-1/);
  assert.ok(!documentChoices({...booking,state:'Draft'}).some(([key])=>key==='cro'));
  const manifest=renderShippingDocument({model:'manifest',number:'MAN-2',state:'Draft',values:{}},'manifest',{jobs:[{number:'JOB-1',values:{'House BL No':'BOL-7'}}],totals:{'Total HBL':1}});
  assert.match(manifest,/JOB-1/);
  assert.match(manifest,/BOL-7/);
});

test('chart accounts preserve leading zeros and classify manual postings for the selected company',()=>{
  const db=openDatabase(':memory:');
  try {
    const account=validateAccount(db,{Code:'0010','Account Name':'Vessel depreciation',Type:'Depreciation',Company:'Local Shipping','Account Currency':'pkr'});
    const put=db.prepare("INSERT INTO records(model,number,state,data,created_at,updated_at) VALUES('chart_of_accounts','TEST','Draft',?,'2026-11-25','2026-11-25')");
    put.run(JSON.stringify(account));
    assert.equal(account.Code,'0010');
    assert.equal(account['Account Currency'],'PKR');
    assert.throws(()=>validateAccount(db,{...account,Company:'local shipping'}),/already has an account/);
    assert.doesNotThrow(()=>validateAccount(db,{...account,Company:'Other Shipping'}));
    const values={Company:account.Company,Journal:'Adjustments',Currency:'PKR','Accounting Date':'2026-11-25',lines:{'Journal Items':[{Account:'0010',Debit:'1.23'},{Account:'Cash',Credit:'1.23'}]}};
    const posted=postJournalEntry(structuredClone(values),[{values:account}]);
    assert.equal(posted.lines['Journal Items'][0].Account,'0010 - Vessel depreciation');
    assert.equal(posted.lines['Journal Items'][0].AccountType,'expense');
    assert.throws(()=>postJournalEntry({...structuredClone(values),Company:'Other Shipping'},[{values:account}]),/another company/);
    assert.throws(()=>postJournalEntry({...structuredClone(values),Currency:'USD'},[{values:account}]),/differs from/);
  } finally {db.close();}
});
