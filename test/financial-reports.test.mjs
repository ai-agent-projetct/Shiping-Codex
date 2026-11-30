import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFinancialReport, financialReportCsv } from '../financial-reports.mjs';
import { renderFinancialReport } from '../public/reports.mjs';

const doc = (id,model,date,currency,lines,partner='Customer A') => ({id,model,number:`DOC-${id}`,state:'Posted',values:{Date:date,Currency:currency,Customer:partner,Journal:'Local journal',lines:{'Journal Items':lines}}});
const line=(Account,Debit,Credit,AccountType,Partner)=>({Account,Debit,Credit,AccountType,...(Partner?{Partner}:{})});
const records=[
  doc(1,'invoices','2026-01-01','PKR',[line('Receivable',110,0,'receivable','Customer A'),line('Revenue',0,100,'revenue'),line('Output Tax',0,10,'tax')]),
  doc(2,'bills','2026-01-15','PKR',[line('Expense',40,0,'expense'),line('Input Tax',4,0,'tax'),line('Payable',0,44,'payable','Vendor B')],'Vendor B'),
  doc(3,'payments','2026-01-20','PKR',[line('Cash / Bank A',30,0,'cash'),line('Receivable',0,30,'receivable','Customer A')]),
  doc(4,'credit_notes','2026-02-05','PKR',[line('Revenue',20,0,'revenue'),line('Output Tax',2,0,'tax'),line('Receivable',0,22,'receivable','Customer A')]),
  doc(5,'invoices','2026-01-10','USD',[line('Receivable',50,0,'receivable','Customer A'),line('Revenue',0,50,'revenue')])
];

test('trial balance separates currencies and preserves period opening balances',()=>{
  const report=buildFinancialReport(records,'trial_balance',{from:'2026-02-01',to:'2026-02-28'});
  const receivable=report.rows.find(r=>r.Account==='Receivable'&&r.Currency==='PKR');
  assert.deepEqual(receivable,{Account:'Receivable',Currency:'PKR',Opening:80,Debit:0,Credit:22,Closing:58});
  assert.equal(report.totals.length,2);
  assert.ok(report.totals.every(t=>t.Difference===0&&t.Closing===0));
  assert.equal(report.rows.find(r=>r.Account==='Receivable'&&r.Currency==='USD').Closing,50);
});

test('general and partner ledgers carry opening balances and trace source records',()=>{
  const filters={from:'2026-02-01',to:'2026-02-28',currency:'PKR',partner:'Customer A',account:'Receivable'};
  const general=buildFinancialReport(records,'general_ledger',filters);
  assert.equal(general.rows.length,1);
  assert.equal(general.rows[0].Balance,58);
  assert.equal(general.rows[0].recordId,4);
  assert.equal(general.totals[0].Opening,80);
  assert.equal(general.totals[0].Closing,58);
  const partner=buildFinancialReport(records,'partner_ledger',{from:'2026-02-01',to:'2026-02-28',currency:'PKR',partner:'Customer A'});
  assert.equal(partner.rows.length,1);
  assert.equal(partner.rows[0].Account,'Receivable');
  assert.equal(partner.rows[0].Balance,58);
});

test('financial statements use posted journals, reversed credit notes and typed accounts only',()=>{
  const profit=buildFinancialReport(records,'profit_loss',{currency:'PKR'});
  assert.equal(profit.totals[0].Income,80);
  assert.equal(profit.totals[0].Expense,40);
  assert.equal(profit.totals[0]['Net Profit'],40);
  const balance=buildFinancialReport(records,'balance_sheet',{from:'2026-02-01',to:'2026-02-28',currency:'PKR'});
  assert.equal(balance.totals[0].Assets,92);
  assert.equal(balance.totals[0].Liabilities,52);
  assert.equal(balance.totals[0]['Current Earnings'],40);
  assert.equal(balance.totals[0].Difference,0);
  assert.ok(balance.warnings.some(w=>w.includes('From date is ignored')));
  const unknown=doc(6,'journal_entries','2026-02-01','PKR',[line('Custom untyped account',10,0),line('Revenue',0,10,'revenue')]);
  assert.ok(buildFinancialReport([unknown],'balance_sheet').warnings.some(w=>w.includes('Unclassified accounts')));
});

test('tax summary follows reversed posted tax lines without claiming statutory VAT parity',()=>{
  const report=buildFinancialReport(records,'tax_report',{currency:'PKR'});
  assert.deepEqual(report.totals,[{Currency:'PKR','Input Tax':4,'Output Tax':8,'Net Tax Liability':4}]);
  assert.ok(report.warnings.some(w=>w.includes('not a statutory VAT return')));
});

test('open balances, bank detail and confirmations keep unallocated payments and currencies separate',()=>{
  const date='2026-02-05';
  const aging=buildFinancialReport(records,'aged_receivable',{to:date});
  assert.deepEqual(Object.fromEntries(aging.totals.map(x=>[x.Currency,x.Total])),{PKR:58,USD:50});
  assert.equal(aging.rows.find(row=>row.recordId===3).Total,-30);
  assert.equal(aging.rows.find(row=>row.recordId===1)['31 - 60'],110);
  const confirmation=buildFinancialReport(records,'balance_confirmation_report',{to:date});
  assert.equal(confirmation.rows.find(row=>row.Partner==='Vendor B').Payable,44);
  const bank=buildFinancialReport(records,'bank_ledger_report_detailed',{from:'2026-02-01',to:date});
  assert.equal(bank.total,0);
  assert.equal(bank.totals[0].Opening,30);
  assert.deepEqual(bank.options.accounts,['Cash / Bank A']);
});

test('invoice analysis weights average prices and reverses refunds without mixing currencies',()=>{
  const invoices=structuredClone(records.filter(record=>['invoices','credit_notes'].includes(record.model)));
  invoices[0].values.lines['Invoice Lines']=[{Product:'Freight',Quantity:2,Subtotal:100}];
  invoices[1].values.lines['Invoice Lines']=[{Product:'Freight',Quantity:1,Subtotal:20}];
  invoices[2].values.lines['Invoice Lines']=[{Product:'Freight',Quantity:5,Subtotal:50}];
  const draft={...structuredClone(invoices[0]),id:6,state:'Draft'};
  draft.values.lines['Invoice Lines'][0].Subtotal=200;
  const all=[...invoices,draft];
  const report=measure=>buildFinancialReport(all,'invoice_analysis',{group:'Partner',measure});
  assert.deepEqual(report('Untaxed Total').rows.map(row=>[row.Currency,row.Measure]),[['PKR',80],['USD',50]]);
  assert.deepEqual(report('Average Price').rows.map(row=>row.Measure),[80,10]);
  assert.deepEqual(report('Count').rows.map(row=>row.Measure),[2,1]);
  assert.equal(buildFinancialReport(all,'invoice_analysis',{status:'Draft',measure:'Untaxed Total'}).rows[0].Measure,200);
});

test('voyage and product reports use linked jobs, stored margin cost and journal sides',()=>{
  const docs=structuredClone(records.slice(0,2));
  for(const record of docs)record.values['Service Job ID']=25;
  docs[0].values.lines['Invoice Lines']=[{Product:'Detention',Quantity:2,Subtotal:100,'Unit Cost':20}];
  docs[1].values.lines['Invoice Lines']=[{Product:'Detention',Quantity:2,Subtotal:40}];
  const related=[{id:25,model:'export_jobs',number:'JOB-25',values:{'Job Date':'2026-01-01',Vessel:'QA Vessel','Voyage No':'QA1',
    lines:{Parties:[{'Party Type':'Principal',Party:'Customer A'},{'Party Type':'Principal',Party:'Vendor B'}]}}}];
  const voyage=filters=>buildFinancialReport(docs,'invoices_list_vessel_voyage_wise',filters,{related});
  assert.equal(voyage({vessel:'QA Vessel',onlyPending:'1'}).rows[0].Outstanding,110);
  assert.equal(voyage({vessel:'Other'}).total,0);
  assert.equal(voyage({reportType:'Detention Collection Outstanding Report'}).rows[0]['Outstanding Detention'],100);
  assert.equal(voyage({reportType:'Summary Profit & Loss Report (Vessel Voyage Wise)'}).rows[0]['Net Profit'],60);
  const principal=buildFinancialReport(docs,'accounting_principal_soa_report',{shipment:'Export'},{related});
  assert.equal(principal.total,2);
  assert.equal(principal.totals[0].Outstanding,66);
  assert.equal(buildFinancialReport(docs,'product_margins',{}, {related}).rows[0]['Total Margin'],60);
  delete docs[0].values.lines['Invoice Lines'][0]['Unit Cost'];
  assert.equal(buildFinancialReport(docs,'product_margins',{}, {related}).rows[0]['Total Margin'],'');
});

test('journal lists show posted source links, preserve classification and filter by company',()=>{
  const bank=structuredClone(records[2]);
  Object.assign(bank.values,{Company:'Agency A',Journal:'Agency Bank','Posted Journal Type':'bank'});
  const misc=doc(6,'journal_entries','2026-02-01','PKR',[line('Expense',12,0,'expense'),line('Cash',0,12,'cash')]);
  Object.assign(misc.values,{Company:'Agency B',Journal:'Adjustments',Reference:'<checked>'});
  Object.assign(misc.values.lines['Journal Items'][0],{Label:'Survey','Analytic Account':'QA voyage','Matching #':'M-1'});
  const journals=[{values:{'Journal Name':'Agency Bank',Type:'Miscellaneous',Company:'Agency A'}},{archived:true,values:{'Journal Name':'Adjustments',Type:'Miscellaneous',Company:'Agency B'}}];
  const docs=[...records.filter(record=>record.id!==bank.id),bank,misc];
  const report=(kind,filters)=>buildFinancialReport(docs,kind,filters,{journals});
  assert.deepEqual([...new Set(report('journal_sales').rows.map(row=>row.recordId))],[1,5,4]);
  assert.equal(report('journal_purchases').total,3);
  assert.equal(report('journal_bank_cash',{company:'Agency A',journal:'Agency Bank'}).total,2);
  assert.equal(report('journal_bank_cash',{company:'Agency B'}).total,0);
  const adjustments=report('journal_miscellaneous',{company:'Agency B',limit:1});
  assert.equal(adjustments.total,2);
  assert.deepEqual(adjustments.options.companies,['Agency B']);
  assert.equal(adjustments.rows[0]['Journal Entry'],'DOC-6');
  assert.equal(adjustments.rows[0]['Analytic Account'],'QA voyage');
  assert.equal(adjustments.rows[0]['Matching #'],'M-1');
  const html=renderFinancialReport({model:'miscellaneous',report:adjustments,reportFilters:adjustments.filters});
  assert.match(html,/data-model="journal_entries" data-id="6"/);
  assert.match(html,/&lt;checked&gt;/);
  assert.doesNotMatch(html,/<checked>/);
});

test('invalid dates and malformed posted journals are handled explicitly',()=>{
  assert.throws(()=>buildFinancialReport(records,'general_ledger',{from:'2026-02-30'}),/Invalid from date/);
  assert.throws(()=>buildFinancialReport(records,'general_ledger',{from:'2026-03-01',to:'2026-01-01'}),/From date/);
  const bad=doc(8,'invoices','2026-02-01','PKR',[line('Receivable',100,0,'receivable'),line('Revenue',0,99,'revenue')]);
  const draft={...records[0],state:'Draft'};
  const report=buildFinancialReport([bad,draft],'trial_balance');
  assert.equal(report.total,0);
  assert.ok(report.warnings.some(w=>w.includes('unbalanced')));
  assert.equal(buildFinancialReport([{...records[0],archived:true}],'trial_balance').total,0);
});

test('ledger pagination covers more than 80 rows and CSV exports the complete statement',()=>{
  const docs=Array.from({length:105},(_,i)=>doc(i+1,'invoices','2026-01-01','USD',[line('Receivable',1,0,'receivable'),line('Revenue',0,1,'revenue')]));
  const second=buildFinancialReport(docs,'general_ledger',{account:'Receivable',page:2,limit:80});
  assert.equal(second.total,105);
  assert.equal(second.rows.length,25);
  assert.equal(second.rows[0].Balance,81);
  assert.equal(second.rows.at(-1).Balance,105);
  const all=buildFinancialReport(docs,'general_ledger',{account:'Receivable'},{paginate:false});
  assert.equal(financialReportCsv(all).split('\r\n').length,106);
  const csv=financialReportCsv({columns:[{key:'Account',label:'Account'},{key:'Balance',label:'Balance'}],rows:[{Account:'=SUM(A1)',Balance:-1}]});
  assert.match(csv,/'=SUM/);
  assert.match(csv,/,"-1"/);
  assert.doesNotMatch(csv,/'-1/);
});

test('report UI exposes basis, filters, pagers, per-currency balances and safe record links',()=>{
  const report=buildFinancialReport(records,'general_ledger',{currency:'PKR'});
  const html=renderFinancialReport({model:'report_general_ledger',report,reportFilters:{currency:'PKR'}});
  assert.match(html,/Posted local journal items only/);
  assert.match(html,/Download all rows/);
  assert.match(html,/financial-report-open/);
  assert.match(html,/data-model="credit_notes"/);
  assert.match(html,/financial-report-next/);
});
