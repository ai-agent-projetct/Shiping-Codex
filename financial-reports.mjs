import { accountingReportSpecs, voyageReportTypes } from './public/accounting-report-specs.mjs';

const journalKinds={journal_sales:['sales'],journal_purchases:['purchase'],journal_bank_cash:['bank','cash'],journal_miscellaneous:['miscellaneous']};
const kinds = new Set(['trial_balance','general_ledger','partner_ledger','tax_report','balance_sheet','profit_loss',...Object.keys(journalKinds),...Object.keys(accountingReportSpecs)]);
const analysisModels=new Set(['invoices','bills','credit_notes','refunds','receipts','vendor_receipts']);
const accountRoles = {Receivable:'asset',Payable:'liability',Cash:'asset',Bank:'asset','Input Tax':'asset','Output Tax':'liability',Revenue:'income',Expense:'expense',Equity:'equity'};
const error = message => { const e = new Error(message); e.status=422; throw e; };
const accountType = row => {
  const type = String(row.AccountType || row['Account Type'] || '').toLowerCase();
  if (/receivable|asset|bank|cash/.test(type)) return 'asset';
  if (/payable|liability/.test(type)) return 'liability';
  if (/revenue|income/.test(type)) return 'income';
  if (/expense|cost/.test(type)) return 'expense';
  if (/equity/.test(type)) return 'equity';
  return accountRoles[row.Account] || 'unclassified';
};
function minor(value) {
  if (value == null || value === '') return 0;
  if (!['number','string'].includes(typeof value) || !/^\d+(\.\d{1,6})?$/.test(String(value))) error('Posted journal contains an invalid amount.');
  const [whole, fraction=''] = String(value).split('.');
  const result = Number(whole)*100 + Number((fraction+'00').slice(0,2)) + (Number(fraction[2] || 0)>=5 ? 1 : 0);
  if (!Number.isSafeInteger(result)) error('Posted journal amount exceeds supported precision.');
  return result;
}
function add(a, b) { const n=a+b; if(!Number.isSafeInteger(n))error('Report total exceeds supported precision.');return n; }
function isoDate(value) {
  let text = String(value || '').slice(0,10);
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(text)) text=`${text.slice(6)}-${text.slice(0,2)}-${text.slice(3,5)}`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return '';
  const date=new Date(text+'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0,10)===text ? text : '';
}
export function journalType(journals,model,name,company) {
  const matching=journals.filter(r=>r.values['Journal Name']===name&&(!company||!r.values.Company||r.values.Company===company));
  const active=matching.filter(r=>!r.archived);
  const candidates=active.length?active:matching;
  if(candidates.length===1)return String(candidates[0].values.Type || '').trim().toLowerCase();
  if(candidates.length>1)return '';
  if(['invoices','credit_notes','receipts'].includes(model))return 'sales';
  if(['bills','refunds','vendor_receipts'].includes(model))return 'purchase';
  return '';
}
function ledger(records,journals) {
  const entries=[], warnings=[];
  let skipped=0, undated=0;
  for(const record of records) {
    if (record.archived || record.state!=='Posted') continue;
    const v=record.values || {}, lines=v.lines?.['Journal Items'];
    if(!Array.isArray(lines) || !lines.length){skipped++;continue;}
    const date=isoDate(v['Accounting Date'] || v.Date || v['Invoice Date'] || v['Bill Date'] || v['Payment Date']);
    if(!date)undated++;
    const candidate=[],balances=new Map();
    const journal=String(v.Journal || 'Unspecified journal'), company=String(v.Company || '');
    const category=Object.hasOwn(v,'Posted Journal Type') ? v['Posted Journal Type'] : journalType(journals,record.model,journal,company);
    try {
      for(const [index,line] of lines.entries()) {
        if(!line.Account || typeof line.Account!=='string')error('Account is missing.');
        const debit=minor(line.Debit),credit=minor(line.Credit);
        if(debit && credit)error('A journal line contains both debit and credit.');
        if(!debit && !credit)continue;
        const currency=String(line.Currency || v.Currency || v['Invoice Currency'] || 'Unspecified');
        balances.set(currency,add(balances.get(currency)||0,debit-credit));
        const role=String(line.AccountType || line['Account Type'] || line.Account).toLowerCase();
        const side=role.match(/\b(receivable|payable)s?\b/)?.[1] || '';
        candidate.push({recordId:record.id,model:record.model,number:record.number,index,date:isoDate(line.Date)||date,currency,journal,company,category,partner:String(line.Partner || v.Partner || v.Customer || v.Vendor || 'Unspecified partner'),account:line.Account,type:accountType(line),tax:/tax/i.test(String(line.AccountType || line['Account Type'] || '')),control:/receivable|payable/.test(role),side,cash:/\b(cash|bank)\b/.test(role),dueDate:isoDate(line['Due Date'] || line['Date Maturity'] || v['Due Date']),debit,credit,reference:v.Reference || v['Payment Reference'] || v['Bill Reference'] || '',label:line.Label || '',analyticAccount:line['Analytic Account'] || '',taxes:line.Taxes || '',matching:line['Matching #'] || ''});
      }
      if([...balances.values()].some(balance=>balance!==0))error('Journal is unbalanced in its currency.');
      entries.push(...candidate);
    } catch {skipped++;}
  }
  if(skipped)warnings.push(`${skipped} posted record(s) with missing, invalid or unbalanced journal lines were excluded.`);
  if(undated)warnings.push(`${undated} posted record(s) have no valid accounting date; date-filtered reports exclude them.`);
  return {entries:entries.sort((a,b)=>a.date.localeCompare(b.date)||a.recordId-b.recordId||a.index-b.index),warnings};
}
const column = (key,label=key) => ({key,label});
const groupKey = (...parts) => JSON.stringify(parts);
const reportText = value => String(value ?? '').trim().slice(0,500);
const amountColumn=(key,label=key)=>({...column(key,label),amount:true});
function reportParameters(kind,input) {
  const fields=accountingReportSpecs[kind]?.filters;
  if(!fields)return {};
  return Object.fromEntries(Object.entries(fields).map(([name,[label,settings]])=>{
    const value=reportText(input[name]) || settings?.default || '';
    if(value && settings?.choices && !settings.choices.includes(value))error(`Choose a valid ${label}.`);
    return [name,settings?.type==='date'?isoDate(value):settings?.type==='checkbox'?value==='1':value];
  }));
}

function accountDocuments(entries,records,related,asOf,side) {
  const documents=new Map(records.map(record=>[record.id,record]));
  const jobs=new Map(related.filter(record=>['export_jobs','import_jobs','consolidations'].includes(record.model)).map(record=>[record.id,record]));
  const jobsByNumber=new Map([...jobs.values()].map(record=>[record.number,record]));
  const details=entries.filter(entry=>entry.side && (side==='both'||side===entry.side) && entry.date && entry.date<=asOf).map(entry=>{
    const v=documents.get(entry.recordId).values;
    const job=jobs.get(Number(v['Service Job ID'])) || jobsByNumber.get(v['Service Job']);
    const shipping=job?.values || {};
    const invoiceDate=isoDate(v['Invoice Date'] || v['Bill Date']) || entry.date;
    const amount=entry.side==='receivable'?entry.debit-entry.credit:entry.credit-entry.debit;
    const routeType=reportText(v['Shipment Type'] || shipping['Shipment Type']);
    return {...entry,invoiceDate,amount,remaining:amount,
      dueDate:entry.dueDate || invoiceDate,missingDueDate:!entry.dueDate,
      paymentMethod:v['Payment Method'] || '',hbl:v['HBL Number'] || shipping['House BL No'] || shipping['MBL No'] || '',
      job:job?.number || v['Service Job'] || '', shipment:routeType.match(/(?:^|\s)(Import|Export)$/i)?.[1] || routeType,agent:v['Sales Agent'] || shipping['Sales Agent'] || '',
      origin:shipping['Port Of Loading'] || shipping['Origin Port'] || '',destination:shipping['Port Of Discharge'] || shipping['Destination Port'] || '',
      vessel:shipping.Vessel || '',voyage:shipping['Voyage Number'] || shipping['Voyage No'] || '',
      vesselDate:isoDate(shipping['Sailing Date'] || shipping['Arrival Date']),
      exchangeRate:v['Ex.Rate'] || v['Exchange Rate'] || ''
    };
  });
  const byRecord=Map.groupBy(details,entry=>entry.recordId);
  const checks=related.filter(pdc=>pdc.model==='pdc_payments'&&pdc.state==='Done'&&isoDate(pdc.values['Clearing Date'])&&isoDate(pdc.values['Clearing Date'])<=asOf);
  for(const check of checks) {
    const v=check.values, payment=documents.get(Number(v['Payment ID']));
    if(!payment || Number(payment.values['PDC ID'])!==check.id || payment.model!==v['Payment Model'])continue;
    const remittances=byRecord.get(payment.id) || [];
    if(!remittances.length)continue;
    const amount=minor(v['Payment amount']);
    let unapplied=amount;
    const invoices=(byRecord.get(Number(v['Invoice ID'])) || []).filter(row=>row.model===v['Invoice Model'] && row.remaining>0).sort((a,b)=>a.dueDate.localeCompare(b.dueDate)||a.index-b.index);
    for(const invoice of invoices) {
      for(const remittance of remittances) {
        if(!unapplied || !invoice.remaining)break;
        if(remittance.remaining>=0 || ['currency','company','side','partner'].some(key=>remittance[key]!==invoice[key]))continue;
        const applied=Math.min(invoice.remaining,-remittance.remaining,unapplied);
        invoice.remaining-=applied;
        remittance.remaining+=applied;
        unapplied-=applied;
        invoice.paymentMethod='Post Dated Cheque';
      }
    }
  }
  return details;
}

function buildOutstandingReport(kind,filters,entries,records,related) {
  const spec=accountingReportSpecs[kind], aging=kind.startsWith('aged_');
  const statement=kind==='customer_statement_of_account',confirmation=kind==='balance_confirmation_report';
  const today=new Date();
  const monthEnd=new Date(Date.UTC(today.getUTCFullYear(),today.getUTCMonth()+1,0)).toISOString().slice(0,10);
  const asOf=filters.to || (statement?monthEnd:today.toISOString().slice(0,10));
  filters.to=asOf;
  const scope=accountDocuments(entries,records,related,asOf,spec.side);
  const choices=Object.fromEntries(Object.entries(spec.filters).filter(([,options])=>!options[1]).map(([field])=>[field,[...new Set(scope.map(row=>row[field]).filter(Boolean))].sort()]));
  const selected=scope.filter(row=>['account','partner','company','shipment','agent','hbl','job','vessel','voyage'].every(key=>!filters[key] || filters[key]===row[key]));
  const rows=[],totals=[];
  const basis='Posted local balances as of the selected date. Cleared cheques reduce their linked documents. Unallocated payments and credits retain their own entries.';
  const warnings=[];
  if(selected.some(row=>row.amount>0&&row.missingDueDate) && filters.basis!=='Invoice Date' && !confirmation) warnings.push('Entries without a stored due date use the invoice or posting date.');
  const balances=new Map();
  const addTotal=(currency,amount)=>balances.set(currency,add(balances.get(currency)||0,amount));
  const profile=row=>({recordId:row.recordId,model:row.model,Number:row.number,Partner:row.partner,Company:row.company,Currency:row.currency});
  let columns;
  if(aging) {
    const buckets=['Current','1 - 30','31 - 60','61 - 90','91 - 120','> 120'];
    columns=[...['Number','Partner','Label','Bill Date','Due Date','Payment Method'].map(key=>column(key)),amountColumn('Amount Currency'),...['HBL Number','Currency','Job Number','Account'].map(key=>column(key)),
      amountColumn('Current',`As of ${asOf}`),column('Sale Agent'),...buckets.slice(1).map(key=>amountColumn(key)),amountColumn('Total')];
    for(const row of selected.filter(row=>row.remaining!==0)) {
      const basedOn=filters.basis==='Invoice Date'?row.invoiceDate:row.dueDate;
      const days=Math.round((Date.parse(asOf)-Date.parse(basedOn))/86400000);
      const bucket=days<=0?0:Math.min(5,Math.ceil(days/30));
      rows.push({...profile(row),Label:row.label,'Bill Date':row.invoiceDate,'Due Date':row.dueDate,'Payment Method':row.paymentMethod,
        'Amount Currency':row.amount/100,'HBL Number':row.hbl,'Job Number':row.job,Account:row.account,'Sale Agent':row.agent,
        ...Object.fromEntries(buckets.map((key,index)=>[key,index===bucket?row.remaining/100:0])),Total:row.remaining/100});
      addTotal(row.currency,row.remaining);
    }
  } else if(confirmation) {
    columns=[...['Partner','Company','Currency'].map(key=>column(key)),amountColumn('Receivable'),amountColumn('Payable'),amountColumn('Due Amount')];
    for(const group of Map.groupBy(selected,row=>groupKey(row.partner,row.company,row.currency)).values()) {
      const {partner,company,currency}=group[0];
      let receivable=0,payable=0;
      for(const item of group) {
        if(item.side==='receivable')receivable=add(receivable,item.remaining);
        else payable=add(payable,item.remaining);
      }
      if(receivable||payable)rows.push({Partner:partner,Company:company,Currency:currency,Receivable:receivable/100,Payable:payable/100,'Due Amount':add(receivable,-payable)/100});
      addTotal(currency,add(receivable,-payable));
    }
  } else if(statement) {
    columns=[column('Number'),column('Partner'),column('Date'),column('HBL/HAWB/MBL #'),column('JOB #'),column('POL'),column('POD'),
      amountColumn('Invoice Amount','Invoice Amount (Amount in currency)'),column('Invoice Currency'),column('Exchange Rate'),amountColumn('Total Amount'),
      amountColumn('Credit/Debit'),amountColumn('Received/Paid'),amountColumn('Balance'),amountColumn('FC Balance'),column('Vessel'),column('Voyage'),column('Import /Export'),
      column('Sales Agent'),column('ATD/ATA'),column('Inv. Days'),column('Payment Method')];
    for(const row of selected) {
      if(row.amount<0 && row.remaining===0 && row.amount!==row.remaining)continue;
      const paymentState=row.amount===row.remaining?'Not Paid':row.remaining?'Partial':'Paid';
      if(filters.status && (row.amount<=0 || filters.status!==paymentState))continue;
      const documentDate=filters.basis==='Invoice Date'?row.invoiceDate:row.dueDate;
      rows.push({...profile(row),Date:documentDate,'HBL/HAWB/MBL #':row.hbl,'JOB #':row.job,POL:row.origin,POD:row.destination,
        'Invoice Amount':row.amount/100,'Invoice Currency':row.currency,'Exchange Rate':row.exchangeRate,
        'Total Amount':row.amount/100,'Credit/Debit':row.amount<0?row.remaining/100:0,'Received/Paid':row.amount>0?(row.amount-row.remaining)/100:0,
        Balance:row.remaining/100,'FC Balance':row.remaining/100,Vessel:row.vessel,Voyage:row.voyage,'Import /Export':row.shipment,
        'Sales Agent':row.agent,'ATD/ATA':row.vesselDate,'Inv. Days':Math.round((Date.parse(asOf)-Date.parse(row.invoiceDate))/86400000),'Payment Method':row.paymentMethod});
      addTotal(row.currency,row.remaining);
    }
  } else {
    columns=[...['Number','Partner','Company','Invoice Date','Due Date','Status','Salesman','Currency'].map(key=>column(key)),amountColumn('Original Amount'),amountColumn('Paid'),amountColumn('Due Amount')];
    for(const row of selected.filter(row=>row.model==='invoices' && row.remaining>0)) {
      const date=filters.basis==='Invoice Date'?row.invoiceDate:row.dueDate;
      const status=date<asOf?'Overdue':'Non Overdue';
      if(filters.status && filters.status!==status)continue;
      rows.push({...profile(row),'Invoice Date':row.invoiceDate,'Due Date':row.dueDate,Status:status,Salesman:row.agent,
        'Original Amount':row.amount/100,Paid:(row.amount-row.remaining)/100,'Due Amount':row.remaining/100});
      addTotal(row.currency,row.remaining);
    }
  }
  for(const [currency,amount] of balances)totals.push({Currency:currency,Total:amount/100});
  return {rows,columns,totals,options:choices,basis,warnings};
}

function buildInvoiceAnalysis(records,filters) {
  const scope=records.filter(record=>!record.archived && analysisModels.has(record.model) && ['Draft','Posted'].includes(record.state));
  const groups=new Map(), byCurrency=new Map(), partners=new Set(),companies=new Set();
  let skipped=0;
  for(const record of scope) {
    const v=record.values, partner=reportText(v.Customer || v.Vendor),company=reportText(v.Company);
    const date=isoDate(v['Invoice Date'] || v['Bill Date'] || v.Date);
    const due=isoDate(v['Due Date']);
    const day=filters.group==='Due Date'?due:date;
    const currency=v.Currency || 'Unspecified';
    const sign=['credit_notes','refunds'].includes(record.model)?-1:1;
    if(partner)partners.add(partner);
    if(company)companies.add(company);
    if((filters.status!=='All'&&record.state!==filters.status)||(filters.partner&&partner!==filters.partner)||(filters.company&&company!==filters.company))continue;
    if((filters.from||filters.to)&&(!day||(filters.from&&day<filters.from)||(filters.to&&day>filters.to)))continue;
    for(const item of v.lines?.['Invoice Lines'] || []) {
      if(['Section','Note'].includes(item.Type))continue;
      const quantity=Number(item.Quantity);
      let amount;
      try {
        if(!Number.isFinite(quantity)||quantity<0||quantity>1e10||item.Subtotal==null)error('Incomplete invoice line.');
        amount=minor(item.Subtotal);
      } catch { skipped++; continue; }
      const dimension={
        Date:date.slice(0,7),'Due Date':due.slice(0,7),Salesperson:v['Sales Agent'] || v.Salesperson,
        Partner:partner,'Product Category':item['Product Category'],'Status':record.state,'Analytic Account':item['Analytic Account'],Company:company
      }[filters.group] || 'Undefined';
      const key=groupKey(dimension,currency);
      if(!groups.has(key))groups.set(key,{dimension,currency,amount:0,quantity:0,count:0});
      if(!byCurrency.has(currency))byCurrency.set(currency,{currency,amount:0,quantity:0,count:0});
      for(const total of [groups.get(key),byCurrency.get(currency)]) {
        total.amount=add(total.amount,sign*amount);
        total.quantity+=sign*quantity;
        total.count++;
      }
    }
  }
  const value=group=>({
    'Untaxed Total':group.amount/100,
    'Average Price':group.quantity?Math.round(group.amount/group.quantity)/100:0,
    'Product Quantity':Number(group.quantity.toFixed(6)),
    Count:group.count
  })[filters.measure];
  const rules=filters.group==='Date'||filters.group==='Due Date';
  const direction=filters.sort==='Descending'?-1:1;
  const rows=[...groups.values()].sort((a,b)=>a.currency.localeCompare(b.currency)||direction*(rules?a.dimension.localeCompare(b.dimension):value(a)-value(b))).map(group=>({
    Group:group.dimension,Currency:group.currency,Measure:value(group)
  }));
  const totals=[...byCurrency.values()].map(group=>({Currency:group.currency,[filters.measure]:value(group)}));
  return {rows,columns:[column('Group',filters.group),column('Currency'),{...column('Measure',filters.measure),amount:['Untaxed Total','Average Price'].includes(filters.measure)}],
    totals,options:{partner:[...partners].sort(),company:[...companies].sort()},
    basis:'Local invoice and bill lines, grouped by currency. Credit notes and refunds reverse quantity and untaxed amount. Count counts invoice lines.',
    warnings:skipped?[`${skipped} invoice line(s) with missing subtotal or invalid quantity were excluded.`]:[]};
}

const localToday=()=>new Date().toISOString().slice(0,10);
const rangeIncludes=(date,filters)=>(!filters.from&&!filters.to)||!!date&&(!filters.from||date>=filters.from)&&(!filters.to||date<=filters.to);
const jobModels=new Set(['export_jobs','import_jobs','consolidations']);

function productMargins(records,settlements,filters) {
  const groups=new Map(),totals=[],warnings=[];
  const byId=Map.groupBy(settlements,row=>row.recordId);
  const eligible=records.filter(r=>analysisModels.has(r.model)&&!r.archived&&
    (r.state==='Posted'||r.state==='Draft'&&filters.status==='Draft, Open and Paid'));
  for(const record of eligible){
    const v=record.values,currency=v.Currency || 'Unspecified';
    if(!rangeIncludes(isoDate(v['Invoice Date'] || v['Bill Date'] || v.Date),filters))continue;
    const positions=byId.get(record.id) || [];
    if(filters.status==='Paid'&&(!positions.length||!positions.every(position=>position.remaining===0)))continue;
    const purchase=['bills','refunds','vendor_receipts'].includes(record.model),sign=['credit_notes','refunds'].includes(record.model)?-1:1;
    for(const item of v.lines?.['Invoice Lines'] || []){
      if(['Section','Note'].includes(item.Type)||!item.Product||item.Subtotal==null)continue;
      const product=reportText(item.Product),key=groupKey(product,currency);
      const units=Number(item.Quantity);
      if(!Number.isFinite(units)||units<0)continue;
      if(!groups.has(key))groups.set(key,{product,currency,sold:0,bought:0,revenue:0,purchases:0,cost:0,known:true});
      const group=groups.get(key),amount=sign*minor(item.Subtotal);
      if(purchase){
        group.purchases=add(group.purchases,amount);
        group.bought+=sign*units;
      }else{
        group.revenue=add(group.revenue,amount);
        group.sold+=sign*units;
        const explicitCost=item['Total Cost'] ?? item['Cost Amount'];
        const unitCost=item['Unit Cost'] ?? item['Cost Rate per Unit'];
        if(explicitCost!==null&&explicitCost!==undefined&&explicitCost!=='')group.cost=add(group.cost,sign*minor(explicitCost));
        else if(unitCost!==null&&unitCost!==undefined&&unitCost!=='')group.cost=add(group.cost,sign*Math.round(minor(unitCost)*units));
        else group.known=false;
      }
    }
  }
  const rows=[...groups.values()].sort((a,b)=>a.product.localeCompare(b.product)||a.currency.localeCompare(b.currency)).map(group=>({
    Product:group.product,Currency:group.currency,'Quantity Sold':Number(group.sold.toFixed(6)),'Quantity Purchased':Number(group.bought.toFixed(6)),
    'Sales Turnover':group.revenue/100,'Purchase Turnover':group.purchases/100,
    'Average Sale Price':group.sold?Math.round(group.revenue/group.sold)/100:0,
    'Average Purchase Price':group.bought?Math.round(group.purchases/group.bought)/100:0,'Total Cost':group.known?group.cost/100:'',
    'Total Margin':group.known?add(group.revenue,-group.cost)/100:'',
    'Margin Rate':group.known&&group.revenue?Math.round(10000*(group.revenue-group.cost)/group.revenue)/100:''
  }));
  if([...groups.values()].some(group=>!group.known))warnings.push('Margin is blank where the sale lines lack stored cost. Purchase turnover is shown separately.');
  const columns=[...['Product','Currency','Quantity Sold','Quantity Purchased'].map(key=>column(key)),
    ...['Sales Turnover','Purchase Turnover','Average Sale Price','Average Purchase Price','Total Cost','Total Margin'].map(key=>amountColumn(key)),column('Margin Rate')];
  return {rows,columns,totals,warnings,options:{},basis:'Amounts are computed by product and currency from local invoice lines. Credit notes and vendor refunds reverse their original side.'};
}

function voyageReport(kind,records,related,entries,settlements,filters) {
  const principal=kind==='accounting_principal_soa_report';
  const type=filters.reportType;
  const profit=type===voyageReportTypes[3]||type===voyageReportTypes[4];
  const summary=type===voyageReportTypes[4];
  const refunds=type===voyageReportTypes[2],detention=type===voyageReportTypes[1];
  const byDocument=new Map(records.map(record=>[record.id,record]));
  const allJobs=related.filter(job=>!job.archived&&jobModels.has(job.model)).map(job=>{
    const v=job.values,shipment=job.model==='export_jobs'?'Export':job.model==='import_jobs'?'Import':
      reportText(v['Shipment Type']).match(/(?:Import|Export)$/i)?.[0] || '';
    const type=shipment.toLowerCase()==='import'?'Import':shipment?'Export':'';
    const date=isoDate(filters.basis==='Job Date'?v['Job Date']:type==='Import'?v['Arrival Date'] || v.ATA || v.ETA:v['Sailing Date'] || v.ATD || v.ETD);
    const principals=(v.lines?.Parties || []).filter(p=>reportText(p['Party Type']).toLowerCase()==='principal').map(p=>reportText(p.Party));
    return {id:job.id,number:job.number,date,shipment:type,vessel:reportText(v.Vessel),voyage:reportText(v['Voyage No'] || v['Voyage Number']),
      agent:reportText(v['Sales Agent']),company:v.Company || '',principals};
  });
  const eligible=allJobs.filter(job=>rangeIncludes(job.date,filters)&&['vessel','voyage','agent','shipment']
    .every(field=>!filters[field]||filters[field]==='All'||filters[field]===job[field]));
  const jobs=new Map(eligible.flatMap(job=>[[String(job.id),job],[job.number,job]]));
  const jobOf=values=>jobs.get(String(values['Service Job ID'] || values['Service Job'] || ''));
  const metadata=job=>({Job:job.number,Vessel:job.vessel,Voyage:job.voyage,'Job / Vessel Date':job.date,'Shipment Type':job.shipment,'Sales Agent':job.agent});
  const optionRows={};
  for(const key of ['vessel','voyage','agent'])optionRows[key]=[...new Set(allJobs.map(j=>j[key]).filter(Boolean))].sort();
  optionRows.partner=[...new Set([...settlements.map(row=>row.partner),...related.filter(row=>row.model==='security_deposit').map(row=>row.values.Partner)].filter(Boolean))].sort();
  const rows=[],totals=[],warnings=[];
  const columnsFor=(labels,amounts)=>[...labels.map(key=>column(key)),...amounts.map(key=>amountColumn(key))];
  let columns;
  if(principal){
    columns=columnsFor(['Number','Job','Vessel','Voyage','Job / Vessel Date','Shipment Type','Sales Agent','Principal','Company','Currency'],['Receivable','Payable','Received / Paid','Outstanding']);
    for(const side of settlements){
      const v=byDocument.get(side.recordId)?.values || {},job=jobOf(v);
      if(!job?.principals.includes(side.partner) || job.company && job.company!==side.company || !analysisModels.has(side.model))continue;
      rows.push({Number:side.number,...metadata(job),Principal:side.partner,Company:side.company,Currency:side.currency,
        Receivable:side.side==='receivable'?side.amount/100:0,Payable:side.side==='payable'?side.amount/100:0,
        'Received / Paid':(side.amount-side.remaining)/100,Outstanding:(side.side==='receivable'?side.remaining:-side.remaining)/100,model:side.model,recordId:side.recordId});
    }
  }else if(profit){
    columns=columnsFor([...(!summary?['Job','Job / Vessel Date']:[]),'Vessel','Voyage','Shipment Type','Company','Currency'],['Revenue','Expense','Net Profit']);
    const groups=new Map();
    for(const entry of entries){
      const v=byDocument.get(entry.recordId)?.values || {},job=jobOf(v);
      if(!job||!['income','expense'].includes(entry.type)||filters.partner&&entry.partner!==filters.partner)continue;
      const key=groupKey(summary?job.vessel:job.number,job.voyage,job.shipment,entry.currency,entry.company);
      if(!groups.has(key))groups.set(key,{...metadata(job),Currency:entry.currency,Company:entry.company,revenue:0,cost:0});
      const group=groups.get(key);
      if(entry.type==='income')group.revenue=add(group.revenue,entry.credit-entry.debit);
      else group.cost=add(group.cost,entry.debit-entry.credit);
    }
    if(filters.status==='Draft')warnings.push('The Profit & Loss calculation uses posted journals.');
    else for(const {revenue,cost,...group} of groups.values())rows.push({...group,Revenue:revenue/100,Expense:cost/100,'Net Profit':add(revenue,-cost)/100});
  }else if(refunds){
    columns=columnsFor(['Number','Deposit','Date','Job','Vessel','Voyage','Shipment Type','Partner','Currency'],['Refund Amount']);
    const deposits=new Map(related.filter(record=>record.model==='security_deposit').map(record=>[record.id,record]));
    for(const doc of records.filter(record=>record.state==='Posted'&&record.values['Deposit Operation']==='Refund')){
      const deposit=deposits.get(Number(doc.values['Security Deposit ID'])),v=deposit?.values || {},job=jobOf(v);
      if(!job||filters.status==='Draft'||filters.partner&&filters.partner!==v.Partner)continue;
      const amount=entries.filter(entry=>entry.recordId===doc.id).reduce((sum,entry)=>add(sum,entry.debit),0);
      if(amount)rows.push({Number:doc.number,Deposit:deposit.number,Date:isoDate(doc.values['Accounting Date']),...metadata(job),
        Partner:v.Partner,Currency:doc.values.Currency,'Refund Amount':amount/100,model:doc.model,recordId:doc.id});
    }
  }else{
    columns=columnsFor(['Number','Job','Vessel','Voyage','Shipment Type','Partner','Currency','Status'],detention?['Detention Amount','Document Balance','Outstanding Detention']:['Invoice Amount','Outstanding']);
    const posted=Map.groupBy(settlements.filter(row=>row.side==='receivable'),row=>row.recordId);
    for(const doc of records.filter(record=>record.model==='invoices'&&(filters.status==='All'||filters.status===record.state))){
      const v=doc.values,job=jobOf(v);
      if(!job||filters.partner&&filters.partner!==v.Customer)continue;
      const lines=posted.get(doc.id) || [];
      if(doc.state==='Posted'&&!lines.length)continue;
      const amount=doc.state==='Draft'?minor(v.Total):lines.reduce((sum,row)=>add(sum,row.amount),0);
      const remaining=doc.state==='Draft'?amount:lines.reduce((sum,row)=>add(sum,row.remaining),0);
      if(filters.onlyPending&&remaining<=0)continue;
      const row={Number:doc.number,...metadata(job),Partner:v.Customer,Currency:v.Currency,Status:doc.state,model:doc.model,recordId:doc.id};
      if(detention) {
        const charges=(v.lines?.['Invoice Lines'] || []).filter(item=>/\bdetention\b/i.test(String(item['Charge Type'] || item.Product || ''))&&!['Section','Note'].includes(item.Type));
        const value=charges.reduce((sum,item)=>add(sum,minor(item.Subtotal)),0);
        if(value)rows.push({...row,'Detention Amount':value/100,'Document Balance':remaining/100,'Outstanding Detention':remaining===0?0:remaining===amount?value/100:''});
      }else rows.push({...row,'Invoice Amount':amount/100,Outstanding:remaining/100});
    }
    if(detention&&rows.some(row=>row['Outstanding Detention']===''))warnings.push('Partially settled invoices show the document balance. Their applied payments have no linked detention-line allocation.');
  }
  const moneyColumns=columns.filter(c=>c.amount);
  for(const [currency,currencyRows] of Map.groupBy(rows,row=>row.Currency || 'Unspecified')){
    const result={Currency:currency};
    for(const {key} of moneyColumns) {
      if(currencyRows.some(row=>row[key]===''))result[key]='';
      else result[key]=currencyRows.reduce((sum,row)=>add(sum,Math.round(row[key]*100)),0)/100;
    }
    totals.push(result);
  }
  return {rows,columns,totals,warnings,options:optionRows,basis:'Includes records with explicit local job links. Date filters follow the selected job or vessel date. Amounts remain in the recorded currency.'};
}

const defaultFilters = input => {
  const filters=Object.fromEntries(['from','to','currency','partner','account'].map(name=>[name,String(input[name] || '').trim().slice(0,500)]));
  for(const name of ['from','to'])if(filters[name]&&!isoDate(filters[name]))error(`Invalid ${name} date. Use YYYY-MM-DD.`);
  if(filters.from && filters.to && filters.from>filters.to)error('From date must be on or before To date.');
  return filters;
};

export function buildFinancialReport(records,kind,input={},options={}) {
  if(!kinds.has(kind)){const e=new Error('Unknown financial report.');e.status=404;throw e;}
  const filters={...defaultFilters(input),...reportParameters(kind,input)};
  const finish=(report,warnings=[])=>{
    const total=report.rows.length,limit=Math.max(1,Math.min(200,Number.parseInt(input.limit)||80)),page=Math.max(1,Math.min(100000,Number.parseInt(input.page)||1));
    return {...report,kind,filters,total,page,limit,warnings:[...warnings,...report.warnings],rows:options.paginate===false?report.rows:report.rows.slice((page-1)*limit,page*limit)};
  };
  if(kind==='invoice_analysis')return finish(buildInvoiceAnalysis(records,filters));
  const source=ledger(records,options.journals || []),warnings=[...source.warnings];
  if(accountingReportSpecs[kind]?.related){
    const related=options.related || [],settlements=accountDocuments(source.entries,records,related,localToday(),'both');
    const report=kind==='product_margins'?productMargins(records,settlements,filters):voyageReport(kind,records,related,source.entries,settlements,filters);
    return finish(report,warnings);
  }
  const categories=journalKinds[kind];
  const scope=categories?source.entries.filter(e=>categories.includes(e.category)):source.entries;
  const choices={currencies:[...new Set(scope.map(e=>e.currency))].sort(),partners:[...new Set(scope.map(e=>e.partner))].sort(),accounts:[...new Set(scope.map(e=>e.account))].sort()};
  if(categories || kind==='bank_ledger_report_detailed') {
    for(const field of ['company','journal']) {
      filters[field]=String(input[field] || '').trim().slice(0,500);
      choices[field==='company'?'companies':'journals']=[...new Set(scope.map(e=>e[field]).filter(Boolean))].sort();
    }
  }
  const entries=scope.filter(e=>(!filters.currency || e.currency===filters.currency)&&(!filters.partner || e.partner===filters.partner)&&(!filters.account || e.account===filters.account)&&(!filters.company||e.company===filters.company)&&(!filters.journal||e.journal===filters.journal));
  const before=e=>!!filters.from && !!e.date && e.date<filters.from;
  const period=e=>(!filters.from && !filters.to || !!e.date)&&(!filters.from || e.date>=filters.from)&&(!filters.to || e.date<=filters.to);
  let rows=[], columns=[], totals=[], basis='Posted local journal items only. Amounts are separate by currency.';
  if(accountingReportSpecs[kind]?.side) {
    return finish(buildOutstandingReport(kind,filters,source.entries,records,options.related || []),warnings);
  } else if(categories) {
    columns=['Date','Company','Journal','Journal Entry','Account','Partner','Reference','Label','Analytic Account','Taxes','Debit','Credit','Matching #','Currency'].map(key=>column(key));
    rows=entries.filter(period).map(e=>({Date:e.date,Company:e.company,Journal:e.journal,'Journal Entry':e.number,Account:e.account,Partner:e.partner,Reference:e.reference,Label:e.label,'Analytic Account':e.analyticAccount,Taxes:e.taxes,Debit:e.debit/100,Credit:e.credit/100,'Matching #':e.matching,Currency:e.currency,recordId:e.recordId,model:e.model}));
    const unclassified=source.entries.filter(e=>!e.category).length;
    if(unclassified)warnings.push(`${unclassified} journal lines lack an identifiable journal type. They are available in General Ledger.`);
    basis+=' Lists use the local journal type or the posted sales or purchase document type.';
  } else if(kind==='general_ledger' || kind==='partner_ledger' || kind==='bank_ledger_report_detailed') {
    const partner=kind==='partner_ledger',bank=kind==='bank_ledger_report_detailed',eligible=entries.filter(e=>partner?e.control:!bank||e.cash),running=new Map();
    if(bank)choices.accounts=[...new Set(scope.filter(e=>e.cash).map(e=>e.account))].sort();
    const key=e=>groupKey(e.currency,partner?e.partner:e.account);
    const opening=new Map();
    for(const e of eligible.filter(before)){const k=key(e);opening.set(k,add(opening.get(k)||0,e.debit-e.credit));}
    for(const [k,balance] of opening)running.set(k,balance);
    rows=eligible.filter(period).map(e=>{
      const k=key(e),balance=add(running.get(k)||0,e.debit-e.credit);running.set(k,balance);
      return {Date:e.date,Number:e.number,Journal:e.journal,Partner:e.partner,Account:e.account,Currency:e.currency,Debit:e.debit/100,Credit:e.credit/100,Balance:balance/100,model:e.model,recordId:e.recordId};
    });
    const groups=new Map();
    for(const e of eligible.filter(period)){const k=key(e);if(!groups.has(k))groups.set(k,{Currency:e.currency,[partner?'Partner':'Account']:partner?e.partner:e.account,Opening:(opening.get(k)||0)/100,debit:0,credit:0});const g=groups.get(k);g.debit=add(g.debit,e.debit);g.credit=add(g.credit,e.credit);}
    for(const [k,balance] of opening)if(!groups.has(k)){const [currency,name]=JSON.parse(k);groups.set(k,{Currency:currency,[partner?'Partner':'Account']:name,Opening:balance/100,debit:0,credit:0});}
    totals=[...groups.values()].map(({debit,credit,...g})=>({...g,Debit:debit/100,Credit:credit/100,Closing:add(Math.round(g.Opening*100),debit-credit)/100}));
    columns=['Date','Number','Journal','Partner','Account','Currency','Debit','Credit','Balance'].map(key=>column(key));
    basis+=partner?' Partner ledger includes receivable/payable control-account lines; other journal sides are excluded.':' Running balances are per account and currency.';
    if(bank)basis+=' The detailed bank ledger includes posted lines classified as Bank or Cash.';
    basis+=' Opening balances include posted entries before From date.';
  } else if(kind==='trial_balance') {
    const groups=new Map();
    for(const e of entries) {
      if(!before(e)&&!period(e))continue;
      const k=groupKey(e.currency,e.account);if(!groups.has(k))groups.set(k,{Account:e.account,Currency:e.currency,opening:0,debit:0,credit:0});const g=groups.get(k);
      if(before(e))g.opening=add(g.opening,e.debit-e.credit);else{g.debit=add(g.debit,e.debit);g.credit=add(g.credit,e.credit);}
    }
    rows=[...groups.values()].map(({opening,debit,credit,...g})=>({...g,Opening:opening/100,Debit:debit/100,Credit:credit/100,Closing:add(opening,debit-credit)/100}));
    columns=['Account','Currency','Opening','Debit','Credit','Closing'].map(key=>column(key));
    const currencyTotals=new Map();for(const g of groups.values()){if(!currencyTotals.has(g.Currency))currencyTotals.set(g.Currency,{Currency:g.Currency,opening:0,debit:0,credit:0});const t=currencyTotals.get(g.Currency);for(const k of ['opening','debit','credit'])t[k]=add(t[k],g[k]);}
    totals=[...currencyTotals.values()].map(({opening,debit,credit,...t})=>({...t,Opening:opening/100,Debit:debit/100,Credit:credit/100,Difference:(debit-credit)/100,Closing:add(opening,debit-credit)/100}));
    basis+=' Opening balances precede From date; period debits and credits are inclusive of both dates.';
  } else if(kind==='tax_report' || kind==='accounting_tax_report') {
    const groups=new Map();
    const unmapped=entries.filter(e=>period(e)&&e.tax&&!['Input Tax','Output Tax'].includes(e.account)).length;
    for(const e of entries.filter(period)) {
      if(!['Input Tax','Output Tax'].includes(e.account))continue;
      if(!groups.has(e.currency))groups.set(e.currency,{Currency:e.currency,input:0,output:0});const g=groups.get(e.currency);
      if(e.account==='Input Tax')g.input=add(g.input,e.debit-e.credit);else g.output=add(g.output,e.credit-e.debit);
      rows.push({Date:e.date,Number:e.number,Partner:e.partner,Account:e.account,Currency:e.currency,Debit:e.debit/100,Credit:e.credit/100,model:e.model,recordId:e.recordId});
    }
    columns=['Date','Number','Partner','Account','Currency','Debit','Credit'].map(key=>column(key));
    totals=[...groups.values()].map(g=>({Currency:g.Currency,'Input Tax':g.input/100,'Output Tax':g.output/100,'Net Tax Liability':(g.output-g.input)/100}));
    warnings.push('Local tax summary only: this shows posted Input Tax and Output Tax account lines, not a statutory VAT return. User-entered local rates, exemptions, jurisdictions and filing eligibility are not verified.');
    if(unmapped)warnings.push(`${unmapped} tax-account line(s) without an Input Tax or Output Tax mapping were excluded.`);
  } else {
    const balanceSheet=kind==='balance_sheet',eligible=entries.filter(e=>balanceSheet?(!filters.to||!!e.date&&e.date<=filters.to):period(e)),groups=new Map(),currencyTotals=new Map();
    if(balanceSheet&&filters.from)warnings.push('Balance Sheet is an as-of report: From date is ignored; all earlier posted balances are included.');
    const unknown=new Set();
    for(const e of eligible) {
      if(e.type==='unclassified')unknown.add(e.account);
      const k=groupKey(e.currency,e.account,e.type);if(!groups.has(k))groups.set(k,{Account:e.account,Type:e.type,Currency:e.currency,balance:0});const g=groups.get(k);g.balance=add(g.balance,['liability','equity','income'].includes(e.type)?e.credit-e.debit:e.debit-e.credit);
      if(!currencyTotals.has(e.currency))currencyTotals.set(e.currency,{Currency:e.currency,asset:0,liability:0,equity:0,income:0,expense:0,unclassified:0});const t=currencyTotals.get(e.currency);t[e.type]=add(t[e.type],['liability','equity','income'].includes(e.type)?e.credit-e.debit:e.debit-e.credit);
    }
    rows=[...groups.values()].filter(g=>balanceSheet||['income','expense','unclassified'].includes(g.Type)).map(({balance,...g})=>({...g,Balance:balance/100}));
    columns=['Account','Type','Currency','Balance'].map(key=>column(key));
    totals=[...currencyTotals.values()].map(t=>balanceSheet?{Currency:t.Currency,Assets:t.asset/100,Liabilities:t.liability/100,Equity:t.equity/100,'Current Earnings':(t.income-t.expense)/100,'Unclassified Net':t.unclassified/100,Difference:(t.asset-t.liability-t.equity-t.income+t.expense)/100}:{Currency:t.Currency,Income:t.income/100,Expense:t.expense/100,'Net Profit':(t.income-t.expense)/100,'Unclassified Net':t.unclassified/100});
    if(unknown.size)warnings.push(`Unclassified accounts require an Account Type before a complete financial statement can be produced: ${[...unknown].join(', ')}.`);
    warnings.push('Account classification uses explicit journal Account Type or the local Receivable, Payable, Bank, Cash, Input Tax, Output Tax, Revenue, Expense and Equity conventions. Statutory layout and chart-of-accounts mapping are not verified.');
  }
  return finish({basis,columns,rows,totals,warnings,options:choices});
}

export function financialReportCsv(report) {
  const quote=value=>{let text=String(value??'');if(typeof value==='string'&&/^[\s]*[=+\-@]/.test(text))text="'"+text;return '"'+text.replaceAll('"','""')+'"';};
  return '\uFEFF'+[report.columns.map(c=>c.label),...report.rows.map(row=>report.columns.map(c=>row[c.key]))].map(row=>row.map(quote).join(',')).join('\r\n');
}
