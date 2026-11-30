import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.mjs';

test('accounting workflows preserve ledger balances, document links, and duplicate guards',async t=>{
  const password='local-workflow-test-only',app=createApp({dbPath:':memory:',adminPassword:password});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${app.server.address().port}`,headers={'content-type':'application/json'};
  async function call(path,method='GET',body,expected=200) {
    const res=await fetch(base+path,{method,headers,body:JSON.stringify(body)});
    const data=await res.json();
    assert.equal(res.status,expected,JSON.stringify(data));
    return {data,token:res.headers.get('set-cookie')?.split(';')[0]};
  }
  const create=async(model,values)=>(await call('/api/records/'+model,'POST',{values},201)).data;
  const load=async record=>(await call(`/api/records/${record.model}/${record.id}`)).data;
  const post=async record=>(await call(`/api/records/${record.model}/${record.id}/transition`,'POST',{version:record.version,state:'Posted'})).data;
  const action=async(record,name,input={},expected=200)=>(await call(`/api/accounting-workflows/${record.model}/${record.id}/${name}`,'POST',{version:record.version,...input},expected)).data;
  const company='QA Agency',currency='PKR';
  const addAccount=(Code,Type,flags={})=>create('chart_of_accounts',{Code,'Account Name':Code,Type,Company:company,'Account Currency':currency,...flags});
  const addJournal=(name,Type,account)=>create('journals',{'Journal Name':name,'Short Code':name,Type,Company:company,Currency:currency,'Default Account':account});
  try {
    const logged=await call('/api/login','POST',{email:'admin@cargo.local',password});
    headers.cookie=logged.token;headers['x-csrf-token']=logged.data.csrf;
    await addAccount('Cash','Bank and Cash');
    await addAccount('Bank','Bank and Cash');
    await addAccount('Deposits','Current Liabilities',{'Security Deposit Account':true});
    await addAccount('Expenses','Expenses');
    await addAccount('Marine','Expenses');
    await addAccount('Port','Expenses');
    await addAccount('Misc','Expenses');
    await addJournal('QA Cash','Cash','Cash');
    const bank=await addJournal('QA Bank','Bank','Bank');
    await addJournal('QA Misc','Miscellaneous','');
    const job=await create('export_jobs',{'Job Date':'2026-11-05','Shipment Type':'Sea Export','Cargo Type':'FCL','Transport Mode':'Sea',Origin:'QA A',Destination:'QA B',
      Company:company,Vessel:'QA Vessel','Voyage No':'QA-5','Sailing Date':'2026-11-09',lines:{Parties:[{'Party Type':'Principal',Party:'QA Principal'}]}});
    const invoice=await post(await create('invoices',{Customer:'QA Principal','Invoice Date':'2026-11-09',Currency:currency,Company:company,
      'Service Job ID':job.id,lines:{'Invoice Lines':[{Quantity:1,Price:100}]}}));
    await post(await create('bills',{Vendor:'Separate vendor','Bill Date':'2026-11-09','Accounting Date':'2026-11-09',Currency:currency,Company:company,
      'Service Job ID':job.id,lines:{'Invoice Lines':[{Quantity:1,Price:12}]}}));

    await t.test('PDC registration reserves balance and clearing posts one payment',async()=>{
      const fields={journal:bank.id,chequeNumber:'007',amount:'60.00',date:'2026-11-10',chequeDate:'2026-11-14'};
      const first=(await action(invoice,'register-pdc',fields)).related;
      assert.equal(first.state,'Registered');
      assert.equal((await load(invoice)).values['Available for PDC'],40);
      assert.match((await action(invoice,'register-pdc',{...fields,chequeNumber:'008'},422)).error,/balance/);
      assert.match((await action(invoice,'register-pdc',{...fields,amount:4},409)).error,/already registered/);
      const deposited=(await action(first,'deposit',{date:'2026-11-12'})).record;
      assert.equal((await load(invoice)).values['Outstanding Balance'],100);
      assert.match((await action(deposited,'clear',{date:'2026-11-13'},422)).error,/Clearing Date/);
      const cleared=(await action(deposited,'clear',{date:'2026-11-14'})).record;
      assert.equal(cleared.state,'Done');
      const payment=await load({model:'payments',id:cleared.values['Payment ID']});
      assert.equal(payment.values.lines['Journal Items'][0].Debit,60);
      assert.equal((await load(invoice)).values['Payment Status'],'Partial');
      assert.equal((await load(invoice)).values['Outstanding Balance'],40);
      const aging='/api/financial-reports/aged_receivable';
      const earlier=(await call(aging+'?to=2026-11-13')).data;
      const current=(await call(aging+'?to=2026-11-14&partner=QA%20Principal')).data;
      assert.equal(earlier.rows.find(row=>row.recordId===invoice.id).Total,100);
      assert.equal(current.rows.length,1);
      assert.equal(current.rows[0].Total,40);
      assert.equal(current.rows[0]['1 - 30'],40);
      assert.equal(current.rows[0]['Payment Method'],'Post Dated Cheque');
      const payable=(await call('/api/financial-reports/aged_payable?to=2026-11-14')).data;
      assert.equal(payable.rows.find(row=>row.Partner==='Separate vendor').Total,12);
      const due=(await call('/api/financial-reports/customer_due_report?to=2026-11-14&status=Overdue')).data;
      assert.equal(due.rows.find(row=>row.recordId===invoice.id)['Due Amount'],40);
      const statement=(await call('/api/financial-reports/customer_statement_of_account?to=2026-11-14&status=Partial')).data;
      assert.equal(statement.rows.find(row=>row.recordId===invoice.id)['Received/Paid'],60);
      assert.equal((await call('/api/financial-reports/customer_statement_of_account?to=2026-11-14&status=Paid')).data.total,0);
      const xlsx=await fetch(base+aging+'?to=2026-11-14&format=xlsx',{headers});
      assert.equal(xlsx.status,200);
      assert.match(xlsx.headers.get('content-type'),/spreadsheetml/);
      assert.match(xlsx.headers.get('content-disposition'),/aged_receivable\.xlsx/);
      assert.equal(Buffer.from(await xlsx.arrayBuffer()).readUInt32LE(),0x04034b50);
      await action(deposited,'clear',{date:'2026-11-14'},409);
      const second=(await action(invoice,'register-pdc',{...fields,amount:40,chequeNumber:'008'})).related;
      assert.equal((await action(second,'return')).record.state,'Returned');
      assert.equal((await load(invoice)).values['Available for PDC'],40);
    });
    await t.test('deposit receipt, bank transfer and partial/full refund post a linked and balanced ledger',async()=>{
      const deposit=await create('security_deposit',{'Deposit Type':'Receive','Deposit Amount':'22.50','Deposit Date':'2026-11-10',Currency:currency,Company:company,Partner:'QA Principal',
        'Payment Method':'Manual',Journal:'QA Cash','Deposit Account':'Deposits','Service Job':job.number});
      const receipt=(await action(deposit,'confirm')).record;
      assert.equal(receipt.values['Refundable Amount'],22.5);
      const transferred=(await action(receipt,'transfer-to-bank',{date:'2026-11-11',journal:bank.id})).record;
      await action(transferred,'transfer-to-bank',{date:'2026-11-11',journal:bank.id},422);
      const partial=(await action(transferred,'refund',{date:'2026-11-12',amount:5})).record;
      assert.equal(partial.values['Refundable Amount'],17.5);
      assert.equal(partial.state,'Posted');
      await action(partial,'refund',{date:'2026-11-12',amount:18},422);
      const refunded=(await action(partial,'refund',{date:'2026-11-14',amount:17.5})).record;
      assert.equal(refunded.state,'Refunded');
      assert.equal(refunded.values['Journal Entries'].length,4);
      for(const item of refunded.values['Journal Entries']){
        const journal=await load({model:'journal_entries',id:item.id});
        const lines=journal.values.lines['Journal Items'];
        assert.equal(journal.state,'Posted');
        assert.equal(lines[0].Debit+lines[1].Debit,lines[0].Credit+lines[1].Credit);
      }
    });
    await t.test('a transfer allocates fractional cents once and leaves a reviewable journal draft',async()=>{
      await post(await create('journal_entries',{Company:company,Currency:currency,Journal:'QA Misc','Accounting Date':'2026-10-15',lines:{'Journal Items':[{Account:'Expenses',Debit:0.1},{Account:'Bank',Credit:0.1}]}}));
      const inactive=await create('automatic_transfer',{Name:'QA costs',Company:company,Currency:currency,Journal:'QA Misc','Start Date':'2026-10-01',Frequency:'Monthly',
        lines:{'Source Accounts':[{Account:'Expenses'}],'Automated Transfer':[['Marine',33.33],['Port',33.33],['Misc',33.34]].map(([account,percent])=>({'Destination Account':account,'Percent (%)':percent}))}});
      const active=(await action(inactive,'activate')).record;
      const entry=(await action(active,'generate',{date:'2026-10-23'})).related;
      assert.equal(entry.state,'Draft');
      assert.deepEqual(entry.values.lines['Journal Items'].map(r=>r.Debit),[0,0.03,0.03,0.04]);
      await post(entry);
      assert.equal((await action(active,'generate',{date:'2026-10-25'})).related.id,entry.id);
    });
    await t.test('a cheque deposit leaves the cash ledger unchanged until clearing',async()=>{
      const draft=await create('security_deposit',{'Deposit Type':'Receive','Deposit Amount':12,'Deposit Date':'2026-11-15',Currency:currency,Company:company,Partner:'QA Principal',
        'Payment Method':'Cheque','Cheque Date':'2026-11-18','Cheque Number':'00422',Journal:'QA Cash','Deposit Account':'Deposits'});
      const confirmed=(await action(draft,'confirm')).record;
      assert.equal(confirmed.state,'Confirmed');
      assert.equal(confirmed.values['Refundable Amount'],0);
      assert.equal(confirmed.values['Journal Entries'],undefined);
      await action(confirmed,'clear',{date:'2026-11-16'},422);
      const cleared=(await action(confirmed,'clear',{date:'2026-11-18'})).record;
      assert.equal(cleared.state,'Posted');
      assert.equal(cleared.values['Refundable Amount'],12);
      assert.equal(cleared.values['Journal Entries'].length,1);
    });
    await t.test('principal summary includes only posted business with an explicit principal and job link',async()=>{
      const draft=await create('principal_soa_summary',{Date:'2026-11-26','From Date':'2026-11-01','To Date':'2026-11-30','Shipment Type':'All','Based On':'Arrival/Sailing Date',Company:company});
      const generated=(await action(draft,'generate')).record;
      assert.equal(generated.state,'Generated');
      assert.deepEqual(generated.values.lines['Principal SOA Summary'],[{Type:'Export',Principal:'QA Principal',Currency:currency,Company:company,Payable:0,Receivable:100,'Net Payable/Receivable':100}]);
    });
  } finally {await app.close();}
});
