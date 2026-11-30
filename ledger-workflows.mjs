import { cents,safeAmount } from './amounts.mjs';
import { chartAccountLabel,resolvePostingAccount } from './accounting-accounts.mjs';
import { recordFromRow } from './db.mjs';

const fail=(message,status=422)=>{throw Object.assign(Error(message),{status});};
const jsDate=value=>new Date(value+'T00:00:00Z');
const iso=date=>date.toISOString().slice(0,10);
const text=value=>typeof value==='string'?value.trim():'';
const rows=(db,model)=>db.prepare('SELECT * FROM records WHERE model=?').all(model).map(recordFromRow);
const jobs=['export_jobs','import_jobs'];
const statementModels=['invoices','bills','credit_notes','refunds'];
export const pdcDocuments=['invoices','bills'];
const monthsByFrequency={Monthly:1,Quarterly:3,Yearly:12};

export function day(value,label) {
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(jsDate(value).getTime())||iso(jsDate(value))!==value)fail(`Enter a valid ${label}.`);
  return value;
}
export function chooseJournal(db,ref,company,currency,types) {
  const name=String(ref ?? '').trim();
  if(!name)fail('Select a journal.');
  const matches=rows(db,'journals').filter(row=>!row.archived&&[String(row.id),row.number,row.values['Journal Name']].includes(name)&&
    (!company||row.values.Company===company)&&types.includes(String(row.values.Type || '').trim().toLowerCase()));
  if(matches.length!==1)fail(`Select one active ${types.join(' or ')} journal for this company.`);
  const journal=matches[0];
  if(!journal.values.Company||currency!==String(journal.values.Currency || '').toUpperCase())fail('The journal must have the same currency and a company.');
  return journal;
}

function chartAccount(chart,ref,company,currency) {
  const line=resolvePostingAccount(chart,ref,company,currency);
  if(!line)fail(`Select a chart account for ${ref || 'this line'}.`);
  const record=chart.find(row=>row.values.Code===line['Account Code']&&row.values.Company===line['Account Company']);
  return {line,record};
}
function journalCash(chart,journal,currency) {
  const configured=journal.values['Default Account'];
  if(!configured)fail('Set a Default Account on the cash or bank journal.');
  const {line,record}=chartAccount(chart,configured,journal.values.Company,currency);
  if(record.values.Type!=='Bank and Cash')fail('The journal Default Account must have type Bank and Cash.');
  return line;
}
const amountLine=(account,delta,Label,Partner)=>({...account,Debit:Math.max(0,delta)/100,Credit:Math.max(0,-delta)/100,Label,...(Partner?{Partner}:{})});
function journalDraft(journal,currency,date,reference,items) {
  return {Company:journal.values.Company,Journal:journal.values['Journal Name'],'Posted Journal ID':journal.id,'Posted Journal Type':text(journal.values.Type).toLowerCase(),
    Currency:currency,'Accounting Date':date,Reference:reference,lines:{'Journal Items':items}};
}

export function normalizeDeposit(values) {
  const v={...values};
  if(!['Receive','Paid'].includes(v['Deposit Type']))fail('Select Receive or Paid.');
  if(!['Manual','Cheque'].includes(v['Payment Method']))fail('Select Manual or Cheque.');
  for(const field of ['Partner','Company','Journal','Deposit Account']) {
    v[field]=text(v[field]);
    if(!v[field]||v[field].length>250)fail(`Enter a valid ${field}.`);
  }
  v.Currency=text(v.Currency).toUpperCase();
  if(!/^[A-Z]{3}$/.test(v.Currency))fail('Use a three-letter deposit currency.');
  v['Deposit Amount']=cents(v['Deposit Amount'],'Deposit Amount')/100;
  if(v['Deposit Amount']<=0)fail('Enter a positive Deposit Amount.');
  day(v['Deposit Date'],'deposit date');
  if(v['Payment Method']==='Cheque') {
    v['Cheque Number']=text(v['Cheque Number']);
    if(!v['Cheque Number']||v['Cheque Number'].length>100)fail('Enter a cheque number.');
    day(v['Cheque Date'],'cheque date');
  }
  v['Ref No#']='';
  for(const key of ['Received Amount','Refunded Amount','Refundable Amount','Adjusted Amount'])v[key]=0;
  for(const key of ['Received Date','Refunded Date','Deposit in Bank Date','Refunded Account Move','Journal Entries','Current Journal ID','Cash Account','Deposit Account Snapshot','Is Refunded Posted'])delete v[key];
  v.lines={'Received Payment Details':[],'Refunded Payment Details':[]};
  return v;
}

export function depositAction(db,record,action,input) {
  const v=structuredClone(record.values),currency=v.Currency,company=v.Company,partner=v.Partner;
  const chart=rows(db,'chart_of_accounts'),ref=record.number+' · '+partner;
  const confirming=action==='confirm'&&record.state==='Draft';
  const clearing=action==='clear'&&record.state==='Confirmed'&&v['Payment Method']==='Cheque';
  if(confirming||clearing) {
    const journal=chooseJournal(db,v.Journal,company,currency,['bank','cash']);
    const deposit=chartAccount(chart,v['Deposit Account'],company,currency);
    const received=v['Deposit Type']==='Receive';
    if(deposit.record.values['Security Deposit Account']!==true||deposit.line.AccountType!==(received?'liability':'asset'))fail('Select a flagged security deposit account of the correct type for this direction.');
    const cash=journalCash(chart,journal,currency),amount=cents(v['Deposit Amount'],'Deposit Amount');
    const delta=received?amount:-amount;
    if(confirming&&v['Payment Method']==='Cheque')return {v,state:'Confirmed'};
    const date=clearing?day(input.date,'clearing date'):day(v['Deposit Date'],'deposit date');
    if(clearing&&(date<v['Deposit Date']||date<v['Cheque Date']))fail('Clearing Date must be on or after the deposit and cheque dates.');
    v['Ref No#']=record.number;
    Object.assign(v,{'Received Amount':received?amount/100:0,'Refundable Amount':amount/100,'Received Date':received?date:'','Current Journal ID':journal.id,
      'Cash Account':cash.Account,'Deposit Account Snapshot':deposit.line.Account});
    v.lines['Received Payment Details'].push({Payer:partner,Memo:v.Memo,Amount:amount/100,'Payment Status':'Posted',Journal:v.Journal,
      ...(clearing?{'Received Cheque Number':v['Cheque Number'],'Received Cheque Date':v['Cheque Date']}:{})});
    return {v,state:'Posted',journal:journalDraft(journal,currency,date,ref,[amountLine(cash,delta,ref),amountLine(deposit.line,-delta,ref,partner)]),operation:'Receipt'};
  }
  if(record.state!=='Posted')fail('This deposit does not allow that action.',409);
  const date=day(input.date,action==='refund'?'refund date':'transfer date');
  if(date<v['Deposit Date']||date<(v['Deposit in Bank Date'] || '')||date<(v['Refunded Date'] || ''))fail('Use a date on or after the prior deposit activity.');
  const journal=chooseJournal(db,v['Current Journal ID'],company,currency,['bank','cash']);
  const cash=chartAccount(chart,v['Cash Account'],company,currency).line;
  const rest=cents(v['Refundable Amount'],'Refundable Amount');
  if(action==='transfer-to-bank') {
    if(v['Deposit Type']!=='Receive'||v['Deposit in Bank Date']||text(journal.values.Type).toLowerCase()!=='cash'||!rest)fail('Only a received balance held in a cash journal can be transferred once.');
    const target=chooseJournal(db,input.journal,company,currency,['bank']),account=journalCash(chart,target,currency);
    if(account.Account===cash.Account)fail('The source and destination accounts must differ.');
    Object.assign(v,{'Deposit in Bank Date':date,'Current Journal ID':target.id,'Cash Account':account.Account});
    return {v,state:record.state,journal:journalDraft(target,currency,date,ref,[amountLine(account,rest,ref),amountLine(cash,-rest,ref)]),operation:'Bank transfer'};
  }
  if(action==='refund') {
    const amount=cents(input.amount,'Refund Amount');
    if(!amount||amount>rest)fail('Refund Amount must be positive and within the refundable balance.');
    const deposit=chartAccount(chart,v['Deposit Account Snapshot'],company,currency).line;
    const delta=v['Deposit Type']==='Receive'?-amount:amount;
    const remaining=rest-amount;
    Object.assign(v,{'Refunded Date':date,'Refundable Amount':remaining/100,'Refunded Amount':safeAmount(cents(v['Refunded Amount'],'Refunded Amount')+amount)/100,'Is Refunded Posted':true});
    v.lines['Refunded Payment Details'].push({'Pay To':partner,Memo:text(input.memo).slice(0,1000),Amount:amount/100,Journal:journal.values['Journal Name']});
    return {v,state:remaining?'Posted':'Refunded',journal:journalDraft(journal,currency,date,ref,[amountLine(cash,delta,ref),amountLine(deposit,-delta,ref,partner)]),operation:'Refund'};
  }
  fail('Unknown deposit action.',404);
}

function transferAccounts(db,values) {
  const currency=text(values.Currency).toUpperCase(),company=values.Company;
  const journal=chooseJournal(db,values.Journal,company,currency,['miscellaneous']);
  const chart=rows(db,'chart_of_accounts');
  const chosen=new Set();
  const account=ref=>{
    const selected=chartAccount(chart,ref,company,currency);
    if(chosen.has(selected.line.Account))fail('Use each account only once across the source and destination lists.');
    if(['asset','liability','receivable','payable'].includes(selected.line.AccountType))fail('Use income, expense or equity accounts for this local transfer.');
    chosen.add(selected.line.Account);
    return selected;
  };
  const sources=(values.lines?.['Source Accounts'] || []).map(row=>account(row.Account));
  const destination=(values.lines?.['Automated Transfer'] || []).map(row=>({account:account(row['Destination Account']),share:cents(row['Percent (%)'],'Percent (%)')}));
  if(!sources.length||!destination.length||destination.some(row=>row.share<=0)||destination.reduce((sum,row)=>sum+row.share,0)!==10000)
    fail('Add source accounts and positive destination percentages that total 100.');
  return {sources,destination,journal,currency};
}
export function validateTransfer(values) {
  if(!Object.hasOwn(monthsByFrequency,values.Frequency))fail('Select Monthly, Quarterly or Yearly.');
  const from=day(values['Start Date'],'start date');
  if(values['End Date']&&day(values['End Date'],'end date')<from)fail('End Date must be on or after Start Date.');
}
export function activateTransfer(db,values) {
  const {sources,destination}=transferAccounts(db,values);
  values.lines={'Source Accounts':sources.map(({record})=>({Account:chartAccountLabel(record.values),Code:record.values.Code,'Account Name':record.values['Account Name'],Type:record.values.Type})),
    'Automated Transfer':destination.map(({account,share})=>({'Destination Account':account.line.Account,'Percent (%)':share/100}))};
  return values;
}
export function transferPeriod(values,inputDate) {
  const offset=monthsByFrequency[values.Frequency],date=jsDate(day(inputDate,'period date'));
  const month=Math.floor(date.getUTCMonth()/offset)*offset;
  const first=iso(new Date(Date.UTC(date.getUTCFullYear(),month,1))),last=iso(new Date(Date.UTC(date.getUTCFullYear(),month+offset,0)));
  const from=first<values['Start Date']?values['Start Date']:first;
  const to=values['End Date']&&values['End Date']<last?values['End Date']:last;
  if(from>to||inputDate<from||inputDate>to)fail('Choose a date inside the transfer configuration period.');
  return {first,from,to};
}
export function transferDraft(db,record,{first,from,to}) {
  const values=record.values;
  const {sources,destination,journal,currency}=transferAccounts(db,values);
  const amounts=new Map(sources.map(({line})=>[line.Account,0]));
  const byCode=new Map(sources.map(({line})=>[line['Account Code'],line.Account]));
  for(const data of db.prepare("SELECT data FROM records WHERE state='Posted' AND archived=0").all()) {
    const posting=JSON.parse(data.data);
    if(posting.Company!==values.Company||posting.Currency!==currency)continue;
    for(const line of posting.lines?.['Journal Items'] || []) {
      const date=text(line.Date);
      const name=byCode.get(line['Account Code']) || line.Account;
      if(amounts.has(name)&&date>=from&&date<=to&&line.Currency===currency)amounts.set(name,safeAmount(amounts.get(name)+cents(line.Debit,'Debit')-cents(line.Credit,'Credit')));
    }
  }
  const net=[...amounts.values()].reduce((sum,value)=>safeAmount(sum+value),0);
  if(!net)fail('No net posted balance was found for those source accounts and dates.');
  if(Math.abs(net)>1e11)fail('The transfer exceeds the supported journal amount.');
  const ref=`${record.number} · ${from} to ${to}`;
  const draft=sources.flatMap(({line})=>amounts.get(line.Account)?[amountLine(line,-amounts.get(line.Account),ref)]:[]);
  const allocations=destination.map(({account,share},index)=>{
    const weight=Math.abs(net)*share;
    return {line:account.line,index,amount:Math.floor(weight/10000),remainder:weight%10000};
  });
  const remaining=Math.abs(net)-allocations.reduce((sum,entry)=>sum+entry.amount,0);
  [...allocations].sort((a,b)=>b.remainder-a.remainder||a.index-b.index).slice(0,remaining).forEach(entry=>entry.amount++);
  for(const {line,amount} of allocations)if(amount)draft.push(amountLine(line,Math.sign(net)*amount,ref));
  return {...journalDraft(journal,currency,to,ref,draft),'Automatic Transfer ID':record.id,'Period Start':from,'Period End':to,'Transfer Window':first};
}

export function pdcStatus(db,invoiceId) {
  let reserved=0,cleared=0;
  for(const data of db.prepare(`SELECT state,data FROM records WHERE model='pdc_payments' AND archived=0
    AND json_extract(data,'$."Invoice ID"')=? AND state IN ('Registered','Deposited','Done')`).all(invoiceId)) {
    const amount=cents(JSON.parse(data.data)['Payment amount'],'Payment amount');
    reserved=safeAmount(reserved+amount);
    if(data.state==='Done')cleared=safeAmount(cleared+amount);
  }
  return {reserved,cleared};
}
export function preparePdc(db,record,input) {
  if(record.state!=='Posted'||record.archived||!pdcDocuments.includes(record.model))fail('Select a posted invoice or vendor bill.');
  const invoice=record.values,currency=invoice.Currency;
  const journal=chooseJournal(db,input.journal,invoice.Company,currency,['bank']);
  const bill=record.model==='bills',partner=invoice[bill?'Vendor':'Customer'];
  const number=text(input.chequeNumber),ref=text(input.reference);
  if(!partner||!number||number.length>100||ref.length>150)fail('Enter a cheque number and a valid party.');
  const registered=day(input.date,'payment date'),cheque=day(input.chequeDate,'cheque date');
  if(registered<(invoice['Accounting Date'] || invoice[bill?'Bill Date':'Invoice Date'] || ''))fail('Payment Date must be on or after the document date.');
  const amount=cents(input.amount,'Payment amount'),remaining=cents(invoice.Total,'Total')-pdcStatus(db,record.id).reserved;
  if(!amount||amount>remaining)fail('Payment amount must be within the balance available for cheque registration.');
  const duplicate=db.prepare(`SELECT id FROM records WHERE model='pdc_payments' AND state IN ('Registered','Deposited','Done')
    AND json_extract(data,'$."Journal ID"')=? AND json_extract(data,'$.Partner')=? COLLATE NOCASE AND json_extract(data,'$."Cheque Number"')=? COLLATE NOCASE`).get(journal.id,partner,number);
  if(duplicate)fail('That cheque is already registered for the journal and party.',409);
  return {Invoice:record.number,'Invoice ID':record.id,'Invoice Model':record.model,'Journal ID':journal.id,'Payment Journal':journal.values['Journal Name'],
    Partner:partner,Currency:currency,Company:journal.values.Company,'Payment amount':amount/100,'Payment Date':registered,'Cheque Date':cheque,'Cheque Number':number,'Cheque Ref':ref};
}

export function summarizePrincipal(db,values) {
  const start=day(values['From Date'],'from date'),end=day(values['To Date'],'to date');
  if(start>end)fail('From Date must be on or before To Date.');
  if(!['Import','Export','All'].includes(values['Shipment Type'])||!['Arrival/Sailing Date','Job Date'].includes(values['Based On']))fail('Select a shipment type and date basis.');
  const selected=text(values.Principal);
  const linked=new Map();
  for(const model of jobs)for(const job of rows(db,model)) {
    const t=model==='export_jobs'?'Export':'Import',v=job.values;
    if(job.archived||values['Shipment Type']!=='All'&&values['Shipment Type']!==t||values.Vessel&&values.Vessel!==v.Vessel||values['Voyage No']&&values['Voyage No']!==v['Voyage No']||values.Company&&values.Company!==v.Company)continue;
    const date=values['Based On']==='Job Date'?v['Job Date']:t==='Export'?v['Sailing Date']:(v.ATA || v.ETA);
    if(!date||text(date).slice(0,10)<start||text(date).slice(0,10)>end)continue;
    const principals=(v.lines?.Parties || []).filter(row=>text(row['Party Type']).toLowerCase()==='principal').map(row=>text(row.Party)).filter(name=>name&&(!selected||selected===name));
    if(principals.length)for(const key of [String(job.id),job.number])linked.set(key,{t,principals,company:v.Company});
  }
  const groups=new Map();
  for(const model of statementModels)for(const document of rows(db,model)) {
    const v=document.values,job=linked.get(String(v['Service Job ID'] || v['Service Job'] || ''));
    const payable=['bills','refunds'].includes(model),partner=text(v[payable?'Vendor':'Customer']);
    if(document.state!=='Posted'||document.archived||!job?.principals.includes(partner)||!v.Currency||job.company&&v.Company!==job.company)continue;
    const key=JSON.stringify([job.t,partner,v.Currency,v.Company || '']);
    const group=groups.get(key) || {Type:job.t,Principal:partner,Currency:v.Currency,Company:v.Company || '',debits:0,credits:0};
    const field=payable?'credits':'debits';
    const sign=['refunds','credit_notes'].includes(model)?-1:1;
    group[field]=safeAmount(group[field]+sign*cents(v.Total,'Total'));
    groups.set(key,group);
  }
  return [...groups.values()].map(({debits,credits,...group})=>({...group,Payable:credits/100,Receivable:debits/100,'Net Payable/Receivable':safeAmount(debits-credits)/100}));
}
