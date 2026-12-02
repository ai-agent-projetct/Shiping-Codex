import http from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { resolve, dirname, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { openDatabase, transaction, recordFromRow } from './db.mjs';
import { financeSpecs, isFinancialModel, isPaymentModel, isDocumentModel, currencyOf } from './public/finance.mjs';
import { validateTariff, matchTariffs, applyTariffs } from './tariffs.mjs';
import { chargeAssignmentOptions,assignmentFilters,previewChargeAssignment,assignJobCharges,jobTariffInput } from './charge-assignment.mjs';
import { isBilledJobCharge,jobChargesLocked,jobChargeSheet,saveManualJobCharge } from './job-charges.mjs';
import { jobChargeSides } from './public/job-charge-spec.mjs';
import { validateAccount,resolvePostingAccount } from './accounting-accounts.mjs';
import { buildFinancialReport, financialReportCsv, journalType } from './financial-reports.mjs';
import { activateUser, administrationAction, availableCatalog, installAdministration, protectAdministration } from './workspace-admin.mjs';
import { installIntegrations, integrationsAction } from './workspace-integrations.mjs';
import { createMailTransport } from './mail-transport.mjs';
import { accountingReportSpecs } from './public/accounting-report-specs.mjs';
import { reportWorkbook } from './report-workbook.mjs';
import { movementValues } from './tracking.mjs';
import { collectionQuery } from './collection-query.mjs';
import { recordValue } from './public/logic.mjs';
import { billNumber, releaseNumber } from './public/shipping-documents.mjs';
import { checklistDraft, validateInspection } from './maintenance-workflow.mjs';
import { referenceChoices, installReferenceData } from './reference-data.mjs';
import { buildOperationReport, operationReportCsv,jobPrincipals } from './operation-reports.mjs';
import { createCommunication } from './communication.mjs';
import { statementOptions,prepareStatement,saveStatement,statementLines,reconciliationCandidates,matchStatement } from './bank-statements.mjs';
import { numeric,cents,signedCents,safeAmount } from './amounts.mjs';
import { day,chooseJournal,normalizeDeposit,depositAction,validateTransfer,activateTransfer,transferPeriod,transferDraft,pdcDocuments,pdcStatus,preparePdc,summarizePrincipal } from './ledger-workflows.mjs';
import { compileEdiTemplate,ediTemplateOptions,prepareEdiImport,importJsonSpecifications,inspectEdiTree } from './edi-import.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const fail = (status, message) => { const error = new Error(message); error.status = status; throw error; };
const now = () => new Date().toISOString();
const token = () => randomBytes(32).toString('hex');
const digest = value => createHash('sha256').update(value).digest('hex');
const safeUser = row => row && ({ id: row.id, email: row.email, name: row.name, role: row.role });

function passwordHash(password) { const salt = randomBytes(16).toString('hex'); return salt + ':' + scryptSync(password, salt, 64).toString('hex'); }
function passwordMatches(password, hash) {
  const [salt, expected] = hash.split(':');
  const actual = scryptSync(password, salt, 64);
  return timingSafeEqual(actual, Buffer.from(expected, 'hex'));
}
export function calculate(values) {
  const v = structuredClone(values);
  const lines = v.lines || {};
  let cost = 0, revenue = 0;
  for (const row of lines.Charges || []) {
    const qty = numeric(row['No of Units'], 'No of Units', 1e6);
    cost = safeAmount(cost + Math.round(qty * cents(row['Cost Rate per Unit'], 'Cost Rate per Unit')));
    revenue = safeAmount(revenue + Math.round(qty * cents(row['Sell Rate per Unit'], 'Sell Rate per Unit')));
  }
  if (lines.Charges) Object.assign(v, {'Estimated Total Cost':cost/100,'Estimated Total Revenue':revenue/100,'Estimated Profit':(revenue-cost)/100,'Estimated Margin Percent':revenue ? Math.round((revenue-cost)/revenue*10000)/100 : 0});
  let subtotal = 0, tax = 0;
  for (const row of lines['Invoice Lines'] || []) {
    if (row.Type === 'Section' || row.Type === 'Note') continue;
    const base = safeAmount(Math.round(numeric(row.Quantity, 'Quantity', 1e6) * cents(row.Price, 'Price')));
    const rawTax=row.Taxes!==undefined && row.Taxes!=='' ? row.Taxes : row['Tax %'] || 0;
    const taxRate=numeric(typeof rawTax==='string' ? rawTax.trim().replace(/%$/,'') : rawTax,'Local tax percentage',100);
    row['Tax %']=taxRate;
    const taxes = Math.round(base * taxRate/100);
    row.Subtotal = base/100; row.Total = safeAmount(base+taxes)/100; subtotal = safeAmount(subtotal+base); tax = safeAmount(tax+taxes);
  }
  if (lines['Invoice Lines']) Object.assign(v, {'Tax Excluded':subtotal/100,Tax:tax/100,Total:safeAmount(subtotal+tax)/100});
  let repair = 0;
  for (const row of lines['Repair Job'] || []) {
    if (row.Currency && v.Currency && row.Currency!==v.Currency) fail(422,'Repair line currency must match the document currency. Exchange conversion is not implemented.');
    const amount = safeAmount(Math.round(numeric(row.Quantity, 'Quantity', 1e6) * cents(row['Unit Price'], 'Unit Price')));
    row.Subtotal = amount/100; repair = safeAmount(repair+amount);
  }
  if (lines['Repair Job']) v['Total Cost'] = repair/100;
  if (lines['Container Summary']) for (const row of lines['Container Summary']) {
    const count = numeric(row.Count, 'Count', 1000000);
    row.TEU = count * (/^20/.test(row['Container Type'] || '') ? 1 : /^4[05]/.test(row['Container Type'] || '') ? 2 : 0);
  }
  return v;
}

export function postJournalEntry(values,accounts=[]) {
  const rows = values.lines?.['Journal Items'] || [];
  if (!values.Journal || !values['Accounting Date'] || !values.Currency) fail(422,'Select a journal, accounting date and currency.');
  const date = new Date(values['Accounting Date']+'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10)!==values['Accounting Date']) fail(422,'Enter a valid accounting date.');
  if (rows.length<2) fail(422,'At least two journal items are required.');
  let debitTotal=0, creditTotal=0;
  for (const row of rows) {
    if (!String(row.Account || '').trim()) fail(422,'Every journal item needs an account.');
    if (row.Currency && row.Currency!==values.Currency) fail(422,'Use a separate journal entry for each currency.');
    const account=resolvePostingAccount(accounts,row.Account,values.Company,values.Currency);
    if(account)Object.assign(row,account);
    const debit=cents(row.Debit,'Debit'), credit=cents(row.Credit,'Credit');
    if (Boolean(debit)===Boolean(credit)) fail(422,'Enter a debit or a credit on each line.');
    Object.assign(row,{Debit:debit/100,Credit:credit/100,Currency:values.Currency,Date:values['Accounting Date']});
    debitTotal=safeAmount(debitTotal+debit);
    creditTotal=safeAmount(creditTotal+credit);
  }
  if (debitTotal!==creditTotal) fail(422,'Total debits and credits must balance before posting.');
  values.Total=debitTotal/100;
  return values;
}

function financialDraft(model,values,definition) {
  if(!isFinancialModel(model))return values;
  let v=structuredClone(values);v.Currency=currencyOf(v) || definition.defaults?.Currency || 'PKR';v.lines ||= {};
  if(isPaymentModel(model)){v.Amount=cents(v.Amount || 0,'Amount')/100;v.Total=v.Amount;}
  else {v.lines['Invoice Lines'] ||= [];v=calculate(v);}
  v.lines['Journal Items']=[];
  return v;
}
function postFinancialDocument(model,values,definition,journals) {
  const spec=financeSpecs[model],v=financialDraft(model,values,definition),partner=v[spec.party];
  if(typeof partner!=='string' || !partner.trim())fail(422,`${spec.party} is required to post.`);
  const date=v['Accounting Date'] || v[spec.date];
  if(!date)fail(422,`${spec.date} is required to post.`);
  validateFieldTypes({date},{date:'date'});
  const currency=String(v.Currency).trim().toUpperCase();if(!/^[A-Z]{3}$/.test(currency))fail(422,'Use a three-letter currency code.');v.Currency=currency;
  const journal=[],add=(Account,amount,debit,AccountType,Label=spec.label,Partner)=>{
    if(!amount)return;
    journal.push({Account,Debit:debit ? amount/100 : 0,Credit:debit ? 0 : amount/100,Currency:currency,Date:date,Label,AccountType,...(Partner ? {Partner} : {})});
  };
  const purchase=spec.party==='Vendor',settlement=purchase ? 'Payable' : 'Receivable',settlementType=purchase ? 'payable' : 'receivable';
  if(spec.payment) {
    if(v['Internal Transfer'])fail(422,'Internal transfers are not implemented. No transfer has been made.');
    if(v['Withholding Tax'] && v['Withholding Tax']!=='0')fail(422,'Withholding tax postings are not implemented.');
    const direction=String(v['Payment Type'] || '').trim().toLowerCase();if(!['send','receive'].includes(direction))fail(422,'Payment Type must be Send or Receive.');
    v['Payment Type']=direction==='send' ? 'Send' : 'Receive';
    if(typeof v['Payment Method']!=='string' || !/^manual(?: payments?)?$/i.test(v['Payment Method'].trim()))fail(422,'Only the local Manual payment method is supported. No bank instruction has been sent.');
    const name=String(v.Journal || '').trim();if(!name)fail(422,'Select a local cash or bank Journal.');
    const matching=journals.filter(row=>!row.archived&&[row.number,String(row.id),row.values['Journal Name'],row.values.Name].includes(name));
    const scoped=matching.filter(row=>!v.Company||!row.values.Company||row.values.Company===v.Company);
    if(scoped.length>1)fail(422,'Select a unique journal for the payment company.');
    const selected=scoped[0];
    if(!selected&&matching.length)fail(422,'Payment company must match the journal company.');
    if(!selected)fail(422,'Create and select a local cash or bank journal before posting a payment.');
    if(!['bank','cash'].includes(String(selected.values.Type || '').trim().toLowerCase()))fail(422,'Payments require a cash or bank journal.');
    if(selected.values.Currency && String(selected.values.Currency).trim().toUpperCase()!==currency)fail(422,'Payment currency must match the selected journal currency. Currency conversion is not implemented.');
    v.Journal=String(selected.values['Journal Name'] || selected.values.Name || selected.number);
    if(!v.Company&&selected.values.Company)v.Company=selected.values.Company;
    v['Posted Journal Type']=String(selected.values.Type).trim().toLowerCase();
    v['Posted Journal ID']=selected.id;
    const configuredAccount=selected.values['Default Account'];if(configuredAccount!=null && !['string','number'].includes(typeof configuredAccount))fail(422,'The journal ledger account is invalid.');
    const account=String(configuredAccount || `Cash / ${v.Journal}`).trim();if(!account)fail(422,'The payment journal needs a ledger account.');
    const amount=cents(v.Amount,'Amount');if(amount<=0)fail(422,'Amount must be positive to post a payment.');
    const receive=direction==='receive',label=String(v.Memo || v['Payment Reference'] || spec.label);
    add(account,amount,receive,'cash',label);add(settlement,amount,!receive,settlementType,label,partner.trim());
    v.Total=amount/100;
  } else {
    const lines=v.lines['Invoice Lines'].filter(row=>row.Type!=='Section' && row.Type!=='Note');
    if(!lines.some(row=>numeric(row.Quantity,'Quantity')>0))fail(422,'Add an invoice line before posting.');
    const total=cents(v.Total,'Total');if(total<=0)fail(422,'Document total must be positive.');
    const reverse=['credit_note','refund'].includes(spec.kind),itemDebit=reverse ? !purchase : purchase;
    for(const row of lines) {
      if(row.Account!=null && !['string','number'].includes(typeof row.Account))fail(422,'Line Account must identify a ledger account.');
      const account=String(row.Account || (purchase ? 'Expense' : 'Revenue')).trim();if(!account)fail(422,'Line Account must not be blank.');
      add(account,cents(row.Subtotal,'Subtotal'),itemDebit,purchase ? 'expense' : 'revenue',String(row.Label || row.Product || spec.label));
    }
    add(purchase ? 'Input Tax' : 'Output Tax',cents(v.Tax,'Tax'),itemDebit,'tax');
    add(settlement,total,!itemDebit,settlementType,spec.label,partner.trim());
    v['Payment Status']='Not Paid';
  }
  const balance=journal.reduce((sum,row)=>safeAmount(sum+cents(row.Debit,'Debit')-cents(row.Credit,'Credit')),0);
  if(balance!==0)fail(422,'Journal must balance.');
  v.lines['Journal Items']=journal;v['Posted At']=now();return v;
}

export function summarizeRecords(records) {
  const byState = {}, groups = new Map();
  let invoices = 0;
  for (const record of records) {
    byState[record.state] = (byState[record.state] || 0) + 1;
    if (!isFinancialModel(record.model)) continue;
    invoices++;
    const journal = String(record.values.Journal || 'Unspecified journal');
    const currency = currencyOf(record.values) || 'Unspecified';
    const key = JSON.stringify([record.model, journal, currency]);
    if (!groups.has(key)) groups.set(key, { model:record.model, journal, currency, count:0, draftCount:0, postedCount:0, draftCents:0, postedCents:0 });
    const group = groups.get(key);
    group.count++;
    if (record.state === 'Draft') { group.draftCount++; group.draftCents = safeAmount(group.draftCents + cents(record.values.Total, 'Total')); }
    if (record.state === 'Posted') { group.postedCount++; group.postedCents = safeAmount(group.postedCents + cents(record.values.Total, 'Total')); }
  }
  return { records:records.length, byState, invoices, journals:[...groups.values()].map(({draftCents, postedCents, ...group}) => ({...group, draftTotal:draftCents/100, postedTotal:postedCents/100})) };
}

export function summarizeManifest(jobs) {
  const mbls = new Set(), containers = new Map();
  let hbls = 0, summaryTotal = 0, summary20 = 0, summary40 = 0;
  for (const job of jobs) {
    const values = job.values;
    if (values['House BL No']) hbls++;
    const master = values['Master BL No'] || values['MBL No'];
    if (master) mbls.add(String(master));
    const detail = values.lines?.['Container Detail']?.length ? values.lines['Container Detail'] : values.lines?.['Container Details'] || [];
    if (detail.length) detail.forEach((row, index) => containers.set(String(row.Container || row['Container Number'] || `${job.model}:${job.id}:${index}`), String(row['Size/Type'] || row['Container Type'] || '')));
    else for (const row of values.lines?.['Container Summary'] || []) {
      const count = numeric(row.Count, 'Container count', 1e6);
      if (!Number.isInteger(count)) fail(422, 'Container count must be a whole number.');
      summaryTotal += count;
      if (/^20/.test(row['Container Type'] || '')) summary20 += count;
      if (/^40/.test(row['Container Type'] || '')) summary40 += count;
    }
  }
  return {'Total HBL':hbls, 'Total MBL':mbls.size, 'Total Container':containers.size+summaryTotal, 'Total 20FT':[...containers.values()].filter(type => /^20/.test(type)).length+summary20, 'Total 40FT':[...containers.values()].filter(type => /^40/.test(type)).length+summary40};
}

function validateFieldTypes(values,types={}) {
  for(const [name,type] of Object.entries(types)) {
    const value=values[name];if(value===undefined || value===null || value==='')continue;
    if(type==='boolean' && typeof value!=='boolean')fail(422,`${name} must be true or false.`);
    if(type==='integer' && !Number.isInteger(numeric(value,name,1000000)))fail(422,`${name} must be a whole number.`);
    if(type==='number' || type==='money')numeric(value,name);
    if(type==='signed-money')signedCents(value,name);
    if(type==='date') {
      if(typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?)?$/.test(value))fail(422,`${name} must be a valid ISO date.`);
      const date=new Date(value.length===10 ? value+'T00:00:00Z' : value+'Z');
      if(!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10)!==value.slice(0,10))fail(422,`${name} must be a valid date.`);
    }
  }
}
function validateValues(values, definition) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) fail(422, 'values must be an object.');
  function inspect(value, depth=0) {
    if (depth > 8) fail(422, 'Data is nested too deeply.');
    if (typeof value === 'string' && value.length > 100000) fail(422, 'Text is too long.');
    if (typeof value === 'number' && !Number.isFinite(value)) fail(422, 'Numbers must be finite.');
    if (value && typeof value === 'object') {
      if (Array.isArray(value) && value.length > 1000) fail(422, 'At most 1000 lines are allowed.');
      for (const [key, item] of Object.entries(value)) {
        if (['__proto__','constructor','prototype'].includes(key)) fail(422, 'Invalid field name.');
        inspect(item,depth+1);
      }
    }
  }
  inspect(values);
  for (const name of definition.required || []) if (values[name] == null || String(values[name]).trim() === '') fail(422, `${name} is required.`);
  if (values.lines && (typeof values.lines !== 'object' || Array.isArray(values.lines))) fail(422, 'lines must be an object.');
  for (const [name, rows] of Object.entries(values.lines || {})) if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) fail(422, `Invalid ${name} lines.`);
  for (const name of ['Gross Weight','Net Weight','Volume','Goods Value','Insurance Value','Packs','Exchange Rate','Ex.Rate']) if (values[name] != null && values[name] !== '') numeric(values[name], name);
  validateFieldTypes(values,definition.fieldTypes);
  for(const table of definition.tables || [])for(const row of values.lines?.[table.title] || [])validateFieldTypes(row,table.fieldTypes);
  if (values['Booking Expiry Date'] && values.Date && values['Booking Expiry Date'] < values.Date) fail(422,'Booking Expiry Date must be on or after Date.');
  return definition.pricingDefinition ? validateTariff(structuredClone(values)) : calculate(values);
}

function saveChartAccount(db,values,recordId) {
  validateAccount(db,values,recordId);
  const debit=cents(values['Opening Debit'],'Opening Debit');
  const credit=cents(values['Opening Credit'],'Opening Credit');
  if(debit&&credit)fail(422,'Enter an opening debit or an opening credit for each account.');
  values['Opening Debit']=debit/100;
  values['Opening Credit']=credit/100;
}

function isPrincipal(values) {
  return String(values?.['Party Types'] || '').split(',').some(type=>type.trim().toLowerCase()==='principal');
}
function aliasValues(model,values) {
  if(model!=='principals'||!values||typeof values!=='object'||Array.isArray(values)||isPrincipal(values))return values;
  return {...values,'Party Types':['Principal',values['Party Types']].filter(Boolean).join(', ')};
}

async function readBody(req, maxBytes=2*1024*1024) {
  if (!(req.headers['content-type'] || '').includes('application/json')) fail(415,'Use application/json.');
  const chunks=[]; let size=0;
  for await (const chunk of req) { size += chunk.length; if (size > maxBytes) fail(413,'Request is too large.'); chunks.push(chunk); }
  try { const body=JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400,'Expected a JSON object.'); return body; }
  catch (error) { if (error.status) throw error; fail(400,'Invalid JSON.'); }
}

export function createApp(options={}) {
  const publicDir = resolve(options.publicDir || resolve(root,'public'));
  const dataDir = resolve(options.dataDir || resolve(root,'data'));
  if (!options.dbPath || options.dbPath !== ':memory:') mkdirSync(dataDir,{recursive:true});
  const db = openDatabase(options.dbPath || resolve(dataDir,'cargo.sqlite'));
  installAdministration(db);
  installIntegrations(db);
  const mailTransport=options.mailTransport || createMailTransport();
  const communication = createCommunication(db);
  if (!options.catalog) installReferenceData(db);
  const rawCatalog = () => options.catalog || JSON.parse(readFileSync(resolve(publicDir,'catalog.json'),'utf8'));
  const getCatalog = user => availableCatalog(db,rawCatalog(),user);
  let firstPassword;
  if (!db.prepare('SELECT id FROM users LIMIT 1').get()) {
    firstPassword = options.adminPassword || randomBytes(18).toString('base64url');
    db.prepare('INSERT INTO users(email,name,password,role) VALUES(?,?,?,?)').run('admin@cargo.local','Cargo ERP Administrator',passwordHash(firstPassword),'admin');
    if (!options.adminPassword) writeFileSync(resolve(dataDir,'local-access.txt'),`Local development only\nEmail: admin@cargo.local\nPassword: ${firstPassword}\n`,{mode:0o600});
  }
  const loginAttempts = new Map();
  const modelDefinition = model => { const models=getCatalog().models; if (!Object.hasOwn(models,model)) fail(404,'Unknown module.'); return models[model]; };
  const requireImplemented = def => {
    if (def.coverage==='menu-only' || def.view==='report') fail(422,'This screen does not support record changes.');
    if (def.readOnly) fail(403,'This list is read-only.');
  };
  const invoiceBalance = record => {
    if(!pdcDocuments.includes(record.model)||record.state!=='Posted')return record;
    const {cleared,reserved}=pdcStatus(db,record.id);
    const total=cents(record.values.Total,'Total');
    record.values['Outstanding Balance']=Math.max(0,total-cleared)/100;
    record.values['Available for PDC']=Math.max(0,total-reserved)/100;
    if(cleared)record.values['Payment Status']=cleared>=total?'Paid':'Partial';
    return record;
  };
  const find = (model,id) => {
    const row=db.prepare('SELECT * FROM records WHERE model=? AND id=?').get(model,id);if(!row)fail(404,'Record not found.');
    const record=recordFromRow(row);
    if(model==='manifest') {
      const jobs=db.prepare("SELECT * FROM records WHERE archived=0 AND model IN ('export_jobs','import_jobs','consolidations') AND CAST(json_extract(data,'$.\"Manifest ID\"') AS INTEGER)=?").all(record.id).map(recordFromRow);
      Object.assign(record.values,summarizeManifest(jobs));
    }
    return invoiceBalance(record);
  };
  const audit = (id,user,kind,body) => db.prepare('INSERT INTO activity(record_id,user_id,kind,body,created_at) VALUES(?,?,?,?,?)').run(id,user.id,kind,body,now());
  const movement = (values,user,previous) => {
    const job=db.prepare("SELECT * FROM records WHERE model IN ('export_jobs','import_jobs') AND number=? AND archived=0").get(String(values?.['Service Job'] || ''));
    const registry=db.prepare(`SELECT * FROM records WHERE model='container_registry' AND archived=0 AND json_extract(data,'$."Container Number"')=? ORDER BY id LIMIT 1`).get(String(values?.['Container Number'] || ''));
    return movementValues(values,recordFromRow(job),recordFromRow(registry),user,previous,now());
  };
  const checkVersion = (record,version) => { if (!Number.isInteger(version) || version !== record.version) fail(409,'This record changed. Reload before saving.'); };
  const activeJournalRows=()=>db.prepare("SELECT * FROM records WHERE model='journals'").all().map(recordFromRow);
  const chartRows=()=>db.prepare("SELECT * FROM records WHERE model='chart_of_accounts'").all().map(recordFromRow);
  const checkPostingDate=date=>{
    const locked=db.prepare(`SELECT json_extract(data,'$."Journal Entry Lock Date"') AS date FROM records
      WHERE model='lock_dates' AND archived=0 AND json_extract(data,'$."Journal Entry Lock Date"')<>''`).get()?.date;
    if(locked&&date<=locked)fail(422,`Posting is locked through ${locked}.`);
  };
  const sanitizeDeposit=values=>{
    const v=normalizeDeposit(values);
    delete v['House BL No'];
    if(v['Service Job']) {
      const job=db.prepare("SELECT * FROM records WHERE model IN ('export_jobs','import_jobs') AND archived=0 AND number=?").get(String(v['Service Job']));
      if(!job||JSON.parse(job.data).Company!==v.Company)fail(422,'Select a saved service job from the deposit company.');
      v['House BL No']=JSON.parse(job.data)['House BL No'] || '';
    }
    return v;
  };
  const save = (record, values, state=record.state) => {
    const changed=db.prepare('UPDATE records SET data=?,state=?,version=version+1,updated_at=? WHERE id=? AND version=?').run(JSON.stringify(values),state,now(),record.id,record.version);
    if (!changed.changes) fail(409,'This record changed. Reload before saving.');
    return find(record.model,record.id);
  };
  const insert = (model,values,user) => {
    const def=modelDefinition(model); requireImplemented(def);
    if(model==='container_movements')values=movement(values,user);
    if(['export_jobs','import_jobs','consolidations'].includes(model) && values?.['Manifest ID'])fail(422,'Use the manifest Jobs action to link a job.');
    if(model==='export_jobs' && values && typeof values==='object' && !Array.isArray(values)) {
      values={...def.defaults,...values};
      if(values.Responsible===undefined)values.Responsible=user.name;
      if(values['Job Date']===undefined)values['Job Date']=now().slice(0,10);
    }
    if(model==='manifest' && values && typeof values==='object' && !Array.isArray(values))values={...values,...Object.fromEntries((def.computed || []).map(name=>[name,0]))};
    if(isFinancialModel(model) && values && typeof values==='object' && !Array.isArray(values))values={...def.defaults,...values};
    let v=financialDraft(model,validateValues(values,def),def);
    const date=now();
    if(model==='chart_of_accounts')saveChartAccount(db,v);
    if(model==='lock_dates') {
      if(user.role!=='admin')fail(403,'An administrator must manage the journal entry lock date.');
      if(db.prepare("SELECT id FROM records WHERE model='lock_dates' AND archived=0").get())fail(409,'Edit the existing lock date.');
    }
    if(model==='maintenance')validateInspection(v);
    if(model==='edi_template'&&v.Active===true)compileEdiTemplate(v,getCatalog().models);
    if(model==='security_deposit')v=sanitizeDeposit(v);
    if(model==='automatic_transfer')validateTransfer(v);
    if(model==='principal_soa_summary')v.lines={'Principal SOA Summary':[]};
    const result=db.prepare('INSERT INTO records(model,state,data,created_at,updated_at) VALUES(?,?,?,?,?)').run(model,isFinancialModel(model) ? 'Draft' : def.states?.[0] || 'Draft',JSON.stringify(v),date,date);
    const id=Number(result.lastInsertRowid), number=`${def.prefix || model.toUpperCase()}-${new Date().getUTCFullYear()}-${String(id).padStart(5,'0')}`;
    if(['security_deposit','principal_soa_summary'].includes(model))v['Ref No#']=number;
    db.prepare('UPDATE records SET number=?,data=? WHERE id=?').run(number,JSON.stringify(v),id);
    audit(id,user,'create','Record created'); return find(model,id);
  };
  function accountingWorkflow(record,action,body,user) {
    const {model,state,number}=record;
    let values=structuredClone(record.values),next=state;
    if(pdcDocuments.includes(model)&&action==='register-pdc') {
      const pdc=insert('pdc_payments',preparePdc(db,record,body),user);
      audit(record.id,user,'pdc',`Registered cheque payment ${pdc.number}.`);
      return {record,related:pdc};
    }
    if(model==='pdc_payments') {
      if(action==='deposit'&&state==='Registered') {
        values['Deposited Date']=day(body.date,'deposit date');
        if(values['Deposited Date']<values['Payment Date'])fail(422,'Deposit Date must be on or after Payment Date.');
        next='Deposited';
      } else if(action==='return'&&state==='Registered')next='Returned';
      else if(action==='bounce'&&state==='Deposited')next='Bounced';
      else if(action==='clear'&&state==='Deposited') {
        const date=day(body.date,'clearing date');
        if(date<values['Cheque Date']||date<values['Deposited Date'])fail(422,'Clearing Date must be on or after the cheque date and deposit date.');
        checkPostingDate(date);
        const invoice=find(values['Invoice Model'],values['Invoice ID']);
        if(invoice.state!=='Posted'||invoice.archived)fail(409,'The originating document must remain posted.');
        if(pdcStatus(db,invoice.id).reserved>cents(invoice.values.Total,'Document total'))fail(409,'The registered cheques exceed the document balance.');
        const payables=invoice.model==='bills',paymentModel=payables?'vendor_payments':'payments',definition=modelDefinition(paymentModel);
        const journal=chooseJournal(db,values['Journal ID'],values.Company,values.Currency,['bank']);
        const payment=insert(paymentModel,{[payables?'Vendor':'Customer']:values.Partner,'Payment Type':payables?'Send':'Receive',
          'Payment Method':'Manual',Date:date,Journal:String(journal.id),Company:values.Company,Currency:values.Currency,
          Amount:values['Payment amount'],'PDC ID':record.id,'Service Job ID':invoice.values['Service Job ID'],
          'Payment Reference':values['Cheque Number'],Memo:number+' · '+invoice.number},user);
        const posted=save(payment,postFinancialDocument(paymentModel,payment.values,definition,activeJournalRows()),'Posted');
        audit(posted.id,user,'pdc',`Posted after clearing ${number} for ${invoice.number}.`);
        audit(invoice.id,user,'pdc',`Cleared ${number} via ${posted.number}.`);
        Object.assign(values,{'Clearing Date':date,Payment:posted.number,'Payment ID':posted.id,'Payment Model':posted.model});
        next='Done';
      } else fail(409,'This cheque does not allow that action.');
    } else if(model==='security_deposit') {
      const out=depositAction(db,record,action,body);
      values=out.v;next=out.state;
      if(out.journal) {
        checkPostingDate(out.journal['Accounting Date']);
        const journal=insert('journal_entries',postJournalEntry({...out.journal,'Security Deposit ID':record.id,'Deposit Operation':out.operation},chartRows()),user);
        const posted=save(journal,journal.values,'Posted');
        audit(posted.id,user,'deposit',`${out.operation} for ${number}.`);
        values['Journal Entries']=[...(values['Journal Entries'] || []),{id:posted.id,number:posted.number,operation:out.operation}];
        if(action==='refund')values['Refunded Account Move']=posted.number;
      }
    } else if(model==='automatic_transfer') {
      if(action==='activate'&&state==='Disabled'){values=activateTransfer(db,values);next='Active';}
      else if(action==='disable'&&state==='Active')next='Disabled';
      else if(action==='generate'&&state==='Active') {
        const period=transferPeriod(values,body.date);
        const prior=db.prepare('SELECT journal_id FROM automatic_transfer_runs WHERE rule_id=? AND period_start=?').get(record.id,period.first);
        if(prior)return {record,related:find('journal_entries',prior.journal_id)};
        const draft=transferDraft(db,record,period);
        const entry=insert('journal_entries',postJournalEntry(draft,chartRows()),user);
        db.prepare('INSERT INTO automatic_transfer_runs(rule_id,period_start,journal_id) VALUES(?,?,?)').run(record.id,period.first,entry.id);
        audit(record.id,user,'transfer',`Generated journal draft ${entry.number}.`);
        return {record,related:entry};
      } else fail(409,'Activate the transfer rule before generating a journal draft.');
    } else if(model==='principal_soa_summary'&&action==='generate'&&state==='Draft') {
      values.lines={'Principal SOA Summary':summarizePrincipal(db,values)};
      next='Generated';
    } else fail(404,'Unknown accounting workflow.');
    const updated=save(record,values,next);
    audit(record.id,user,'accounting',`${action.replaceAll('-',' ')} · ${next}`);
    return {record:updated};
  }
  const server = http.createServer(async (req,res) => {
    const send = (status,data,headers={}) => { res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers}); res.end(JSON.stringify(data)); };
    try {
      res.setHeader('X-Content-Type-Options','nosniff'); res.setHeader('Referrer-Policy','same-origin');
      res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
      const url=new URL(req.url,'http://localhost');
      const path=url.pathname;
      if (!path.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') fail(405,'Method not allowed.');
        const decoded=decodeURIComponent(path), file=resolve(publicDir,'.'+(decoded==='/' || decoded==='/web/login' || decoded==='/web' ? '/index.html' : decoded));
        if (!file.startsWith(publicDir+sep)) fail(403,'Forbidden.');
        if (!existsSync(file) || !statSync(file).isFile()) fail(404,'File not found.');
        const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.png':'image/png','.svg':'image/svg+xml'};
        const extension = extname(file);
        res.writeHead(200,{'Content-Type':types[extension === '.mjs' ? '.js' : extension] || 'application/octet-stream'}); res.end(req.method === 'HEAD' ? undefined : readFileSync(file)); return;
      }
      const mutating=!['GET','HEAD'].includes(req.method);
      const origin=req.headers.origin;
      if (mutating && origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) fail(403,'Cross-origin requests are not allowed.');
      if (path==='/api/activate-account' && req.method==='POST') {
        send(200,activateUser(db,await readBody(req),passwordHash));return;
      }
      if (req.method==='POST' && path==='/api/login') {
        const body=await readBody(req), key=req.socket.remoteAddress || 'local', attempt=loginAttempts.get(key);
        if (attempt && attempt.count>=10 && Date.now()-attempt.time<60000) fail(429,'Too many sign-in attempts. Try again in a minute.');
        if (typeof body.email!=='string' || typeof body.password!=='string' || body.password.length>1000) fail(400,'Email and password are required.');
        const user=db.prepare('SELECT * FROM users WHERE email=?').get(body.email.trim().toLowerCase());
        if (!user || !user.active || user.invite_hash || !passwordMatches(body.password,user.password)) { loginAttempts.set(key,{count:attempt && Date.now()-attempt.time<60000 ? attempt.count+1 : 1,time:Date.now()}); fail(401,'Invalid email or password.'); }
        loginAttempts.delete(key);
        const sessionToken=token(), csrf=token(); db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());
        db.prepare('INSERT INTO sessions(token,user_id,csrf,expires) VALUES(?,?,?,?)').run(digest(sessionToken),user.id,csrf,Date.now()+12*60*60*1000);
        db.prepare('UPDATE users SET last_authentication=? WHERE id=?').run(now(),user.id);
        send(200,{user:safeUser(user),csrf},{'Set-Cookie':`cargo_session=${sessionToken}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`}); return;
      }
      const cookie=(req.headers.cookie || '').split(';').map(x=>x.trim()).find(x=>x.startsWith('cargo_session='))?.slice(14);
      const session=cookie && db.prepare('SELECT sessions.*,users.name,users.email,users.role FROM sessions JOIN users ON users.id=sessions.user_id WHERE token=? AND expires>? AND users.active=1').get(digest(cookie),Date.now());
      const user=session && {id:session.user_id,name:session.name,email:session.email,role:session.role};
      if (path==='/api/session' && req.method==='GET') { send(200,{user:user || null,...(session ? {csrf:session.csrf} : {})}); return; }
      if (!session) fail(401,'Please sign in.');
      if (mutating && req.headers['x-csrf-token']!==session.csrf) fail(403,'Security token expired. Reload and try again.');
      protectAdministration(user,path,req.method);
      if (path.startsWith('/api/admin/')) {
        const action=path.slice('/api/admin/'.length);
        const body=mutating?await readBody(req):{};
        const catalog=rawCatalog();
        const integration=await integrationsAction(db,catalog,req.method,action,body,mailTransport);
        send(200,integration ?? administrationAction(db,catalog,user,req.method,action,body,passwordHash));return;
      }
      if (await communication({path,url,req,user,send,readBody,find,audit})) return;
      if (path==='/api/logout' && req.method==='POST') { db.prepare('DELETE FROM sessions WHERE token=?').run(session.token);send(200,{ok:true},{'Set-Cookie':'cargo_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'});return; }
      if (path==='/api/catalog' && req.method==='GET') { send(200,getCatalog(user)); return; }
      if (path==='/api/references' && req.method==='GET') {send(200,referenceChoices(db,getCatalog(user).models));return;}
      if(path==='/api/container-lines'&&req.method==='POST') {
        const body=await readBody(req);
        if(!['export_jobs','import_jobs'].includes(body.model)||!Number.isInteger(body.id)||typeof body.container!=='string'||!body.container.trim()||body.container.length>100)fail(422,'Select a service job and registered container.');
        const result=transaction(db,()=>{
          const job=find(body.model,body.id);
          checkVersion(job,body.version);
          if(job.archived)fail(409,'Archived jobs are read-only.');
          const principals=jobPrincipals(job.values);
          if(!principals.length)fail(422,'Add a Principal in the job Parties list before adding a container.');
          const box=body.container.trim();
          const candidates=db.prepare(`SELECT data FROM records WHERE model='container_registry' AND archived=0 AND
            json_extract(data,'$."Container Number"')=? COLLATE NOCASE`).all(box).map(row=>JSON.parse(row.data));
          if(candidates.length!==1)fail(422,'Select a unique active container from the registry.');
          const c=candidates[0];
          if(c['Principal Associated']&&!principals.some(p=>p.toLowerCase()===String(c['Principal Associated']).trim().toLowerCase()))fail(422,'The container is associated with a different principal.');
          const vals=structuredClone(job.values);
          vals.lines ||= {};
          const items=vals.lines['Container Detail'] ||= [];
          if(items.length>=1000)fail(422,'A job can have at most 1,000 container lines.');
          if(items.some(row=>String(row.Container || row['Container Number'] || '').trim().toLowerCase()===box.toLowerCase()))fail(409,'This container is already on the selected job.');
          items.push({Container:c['Container Number'],'Size/Type':c['Size/Type'] || ''});
          const updated=save(job,validateValues(vals,modelDefinition(job.model)));
          audit(job.id,user,'container',`Added container ${c['Container Number']}.`);
          return updated;
        });
        send(201,result);return;
      }
      if(path==='/api/edi/options'&&req.method==='GET') {send(200,{templates:ediTemplateOptions(db)});return;}
      if(path==='/api/edi/tree'&&req.method==='POST') {
        const {xml}=await readBody(req,3*1024*1024);
        send(200,inspectEdiTree(xml));return;
      }
      if(['/api/edi/preview','/api/edi/import'].includes(path)&&req.method==='POST') {
        const body=await readBody(req,3*1024*1024),models=getCatalog().models;
        const prepare=()=>prepareEdiImport(db,body,models,(model,values)=>validateValues({...models[model].defaults,...values},models[model]));
        if(path.endsWith('/preview')) {
          const {model,rows}=prepare();
          send(200,{model,total:rows.length,duplicates:rows.filter(row=>row.existing).length,rows:rows.slice(0,20).map(row=>({key:row.key,values:row.values,existing:row.existing}))});return;
        }
        const result=transaction(db,()=>{
          const {model,rows}=prepare();
          const link=db.prepare('INSERT INTO edi_import_items(template_id,external_key,record_id,fingerprint) VALUES(?,?,?,?)');
          const imported=[];
          for(const row of rows) {
            if(row.existing)continue;
            const record=insert(model,row.values,user);
            link.run(body.templateId,row.key,record.id,row.fingerprint);
            audit(record.id,user,'edi','Created through XML import.');
            imported.push({id:record.id,number:record.number});
          }
          return {model,records:imported,skipped:rows.length-imported.length};
        });
        send(201,result);return;
      }
      if(['/api/json-specifications/preview','/api/json-specifications/import'].includes(path)&&req.method==='POST') {
        const {json}=await readBody(req,3*1024*1024);
        const model='product_json_specifications',definition=modelDefinition(model);
        const specifications=importJsonSpecifications(json,definition);
        const identity=values=>JSON.stringify([String(values['Specification Name'] || '').trim().toLowerCase(),String(values.Model || '').trim().toLowerCase()]);
        const prepare=()=>{
          const existing=new Set(db.prepare("SELECT data FROM records WHERE model='product_json_specifications'").all().map(row=>identity(JSON.parse(row.data))));
          return specifications.map(values=>{
            const checked=validateValues(values,definition),key=identity(checked),duplicate=existing.has(key);
            existing.add(key);
            return {values:checked,duplicate};
          });
        };
        if(path.endsWith('/preview')){
          const rows=prepare();
          send(200,{model,total:rows.length,duplicates:rows.filter(row=>row.duplicate).length,
            rows:rows.slice(0,20).map(row=>({key:row.values['Specification Name'],values:row.values,existing:row.duplicate}))});return;
        }
        const result=transaction(db,()=>{
          const rows=prepare(),records=[];
          for(const row of rows)if(!row.duplicate){
            const record=insert(model,row.values,user);
            audit(record.id,user,'json-import','Created through Product JSON Specification import.');
            records.push({id:record.id,number:record.number});
          }
          return {model,records,skipped:rows.length-records.length};
        });
        send(201,result);return;
      }
      const accountingAction=path.match(/^\/api\/accounting-workflows\/(invoices|bills|security_deposit|pdc_payments|automatic_transfer|principal_soa_summary)\/(\d+)\/([a-z-]+)$/);
      if(accountingAction&&req.method==='POST') {
        const [,model,id,action]=accountingAction,body=await readBody(req);
        const result=transaction(db,()=>{
          const record=find(model,Number(id));
          checkVersion(record,body.version);
          if(record.archived)fail(409,'Archived records are read-only.');
          return accountingWorkflow(record,action,body,user);
        });
        send(200,result);return;
      }
      if(path==='/api/bank-statements/options'&&req.method==='GET') {send(200,statementOptions(db));return;}
      if(['/api/bank-statements/preview','/api/bank-statements/import'].includes(path)&&req.method==='POST') {
        const body=await readBody(req,2*1024*1024);
        if(path.endsWith('/import')) {send(201,transaction(db,()=>saveStatement(db,body,user)));return;}
        const rows=prepareStatement(db,body);
        send(200,{rows:rows.slice(0,10),total:rows.length,duplicates:rows.filter(row=>row.duplicate).length});return;
      }
      if(path==='/api/bank-statements/lines'&&req.method==='GET') {
        const page=Math.max(1,Math.min(Number.parseInt(url.searchParams.get('page'))||1,100000));
        send(200,statementLines(db,{matched:url.searchParams.get('matched')==='1',page}));return;
      }
      const statementAction=path.match(/^\/api\/bank-statements\/lines\/(\d+)\/(candidates|match|undo)$/);
      if(statementAction) {
        const id=Number(statementAction[1]),action=statementAction[2];
        if(action==='candidates'&&req.method==='GET'){send(200,{candidates:reconciliationCandidates(db,id)});return;}
        if(req.method!=='POST'||action==='candidates')fail(405,'Method not allowed.');
        const body=await readBody(req);
        transaction(db,()=>{
          if(action==='match') {
            const line=matchStatement(db,id,body);
            audit(line.recordId,user,'reconciliation',`Matched bank statement line ${id} to journal item ${line.index+1}.`);
          } else {
            if(!Number.isInteger(body.recordId)||!Number.isInteger(body.index))fail(422,'Select a matched transaction.');
            const result=db.prepare('UPDATE bank_statement_lines SET record_id=NULL,line_index=NULL WHERE id=? AND record_id=? AND line_index=?').run(id,body.recordId,body.index);
            if(!result.changes)fail(409,'The match changed. Reload the statement.');
            audit(body.recordId,user,'reconciliation',`Removed bank statement match ${id} from journal item ${body.index+1}.`);
          }
        });
        send(200,{ok:true});return;
      }
      if(path==='/api/maintenance/checklist' && req.method==='POST') {
        const {requestType,lines}=await readBody(req);
        if(typeof requestType!=='string' || !requestType.trim() || requestType.length>250)fail(422,'Choose a request type.');
        const stored=validateValues({lines:lines || {}},{}).lines;
        const query=db.prepare("SELECT data FROM records WHERE model=? AND archived=0");
        const types=query.all('request_type').map(r=>JSON.parse(r.data)).filter(r=>r.Name===requestType);
        const items=query.all('check_list').map(r=>JSON.parse(r.data)).filter(r=>r['Request Type']===requestType);
        items.push(...types.flatMap(row=>row.lines?.['Check List'] || []));
        send(200,{lines:checklistDraft(requestType,items,stored),count:items.length});return;
      }
      if(req.method==='POST' && ['/api/tariffs/match','/api/tariffs/apply'].includes(path)) {
        requireImplemented(modelDefinition('charges_tariff'));
        const body=await readBody(req),definition=modelDefinition('bookings');
        const values=validateValues(body.values,{...definition,required:[]});
        const tariffs=db.prepare("SELECT * FROM records WHERE model='charges_tariff' AND state='Approved' AND archived=0 ORDER BY id").all().map(recordFromRow);
        if(path.endsWith('/match'))send(200,matchTariffs(tariffs,values,body.kind));
        else {const result=applyTariffs(tariffs,values,body.kind,body.selection);result.values=calculate(result.values);send(200,result);}
        return;
      }
      const jobCharge=path.match(/^\/api\/job-charges\/(export_jobs|import_jobs)\/(\d+)\/(revenue|cost)(\/tariff)?$/);
      if (jobCharge) {
        const [,model,id,side,tariff]=jobCharge;
        const spec=jobChargeSides[side],definition=modelDefinition(model);
        const record=find(model,Number(id));
        const editable=['admin','operator'].includes(user.role) && !definition.readOnly && !jobChargesLocked(record);
        const snapshot=job=>({record:job,...jobChargeSheet(job,side),editable});
        if (req.method==='GET' && !tariff) {send(200,snapshot(record));return;}
        if (!editable) fail(403,'This job’s charges are read-only.');
        requireImplemented(definition);
        const approved=()=>db.prepare("SELECT * FROM records WHERE model='charges_tariff' AND state='Approved' AND archived=0 ORDER BY id").all().map(recordFromRow);
        if (tariff) requireImplemented(modelDefinition('charges_tariff'));
        if (req.method==='GET' && tariff) {
          send(200,{...matchTariffs(approved(),jobTariffInput(record),spec.tariff),version:record.version});return;
        }
        if (req.method!=='PUT') fail(405,'Method not allowed.');
        const body=await readBody(req);
        const updated=transaction(db,()=>{
          const current=find(model,Number(id));
          checkVersion(current,body.version);
          if(jobChargesLocked(current)) fail(409,'This job’s charges are read-only.');
          let values;
          if (tariff) {
            const result=applyTariffs(approved(),jobTariffInput(current),spec.tariff,body.selection);
            const prior=current.values.lines?.Charges || [];
            const priced=result.values.lines.Charges;
            if(prior.some((row,i)=>isBilledJobCharge(row) && JSON.stringify(row)!==JSON.stringify(priced[i]))) {
              fail(422,'A selected tariff would change an existing billed charge.');
            }
            values={...current.values,Currency:result.values.Currency,lines:{...current.values.lines,Charges:result.values.lines.Charges}};
          } else {
            values=saveManualJobCharge(current,side,body.index,body.fields);
          }
          const validated=validateValues(values,{...definition,required:[]});
          if (JSON.stringify(validated)===JSON.stringify(current.values)) return current;
          const job=save(current,validated);
          audit(job.id,user,'update',tariff ? `Applied ${spec.title.toLowerCase()} tariffs` : `Saved ${spec.title.toLowerCase()}`);
          return job;
        });
        send(200,snapshot(updated));return;
      }
      if(path==='/api/charge-assignment/options' && req.method==='GET') {
        const jobs=db.prepare("SELECT * FROM records WHERE model IN ('export_jobs','import_jobs') AND archived=0 ORDER BY number").all().map(recordFromRow);
        const tariffs=db.prepare("SELECT * FROM records WHERE model='charges_tariff' AND archived=0 AND state='Approved' ORDER BY number").all().map(recordFromRow);
        send(200,chargeAssignmentOptions(jobs,tariffs));return;
      }
      if(['/api/charge-assignment/preview','/api/charge-assignment/apply'].includes(path) && req.method==='POST') {
        const body=await readBody(req), filters=assignmentFilters(body);
        if(path.endsWith('/preview')) {
          const tariff=find('charges_tariff',filters.tariffId);
          const jobs=db.prepare('SELECT * FROM records WHERE model=? AND archived=0 ORDER BY number').all(filters.model).map(recordFromRow);
          send(200,{jobs:previewChargeAssignment(jobs,tariff,filters),tariffVersion:tariff.version});
          return;
        }
        const targets=body.jobs;
        if(!Array.isArray(targets) || !targets.length || targets.length>200 || targets.some(t=>!t || !Number.isSafeInteger(t.id) || t.id<1 || !Number.isSafeInteger(t.version)))fail(422,'Select 1–200 jobs.');
        if(new Set(targets.map(t=>t.id)).size!==targets.length)fail(422,'Select each job once.');
        const result=transaction(db,()=>{
          const tariff=find('charges_tariff',filters.tariffId);
          if(tariff.archived || tariff.state!=='Approved' || tariff.version!==body.tariffVersion)fail(409,'The selected tariff changed. Get jobs again.');
          let changed=0,applied=0;
          for(const target of targets) {
            const job=find(filters.model,target.id);
            const result=assignJobCharges(job,tariff,filters,target);
            const values=validateValues(result.values,modelDefinition(job.model));
            if(JSON.stringify(values)!==JSON.stringify(job.values)) {
              save(job,values);changed++;
              audit(job.id,user,'update',`Applied ${result.count} ${filters.kind} tariff rate(s) from ${tariff.number}.`);
            }
            applied+=result.count;
          }
          return {changed,applied};
        });
        send(200,result);return;
      }
      const download=path.match(/^\/api\/attachments\/(\d+)\/download$/);
      if (download && req.method==='GET') {
        const attachment=db.prepare('SELECT * FROM attachments WHERE id=?').get(Number(download[1]));
        if (!attachment) fail(404,'Attachment not found.');
        res.writeHead(200,{'Content-Type':attachment.type,'Content-Length':attachment.size,'Content-Disposition':`attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(attachment.name)}`});res.end(Buffer.from(attachment.data));return;
      }
      if (path==='/api/reports' && req.method==='GET') {
        const records=db.prepare('SELECT * FROM records WHERE archived=0').all().map(recordFromRow);
        send(200,summarizeRecords(records));return;
      }
      const financialReport = path.match(/^\/api\/financial-reports\/([a-z_]+)$/);
      if (financialReport && req.method === 'GET') {
        const kind=financialReport[1];
        const includeDraft=['invoice_analysis','product_margins','invoices_list_vessel_voyage_wise'].includes(kind);
        const records = db.prepare("SELECT * FROM records WHERE archived=0 AND (state='Posted' OR (? AND state='Draft')) ORDER BY id").all(+includeDraft).map(recordFromRow);
        if(kind==='journal_bank_cash') {
          const byId=new Map(records.map(record=>[record.id,record]));
          for(const match of db.prepare('SELECT id,record_id,line_index FROM bank_statement_lines WHERE record_id IS NOT NULL').all()) {
            const line=byId.get(match.record_id)?.values.lines?.['Journal Items']?.[match.line_index];
            if(line)line['Matching #']=`BANK-${match.id}`;
          }
        }
        const journals=db.prepare("SELECT * FROM records WHERE model='journals'").all().map(recordFromRow);
        const spec=Object.hasOwn(accountingReportSpecs,kind)?accountingReportSpecs[kind]:null;
        const related=spec?.side||spec?.related
          ? db.prepare("SELECT * FROM records WHERE archived=0 AND model IN ('export_jobs','import_jobs','consolidations','pdc_payments','security_deposit')").all().map(recordFromRow) : [];
        const format=url.searchParams.get('format');
        const report=buildFinancialReport(records, kind, Object.fromEntries(url.searchParams), {paginate:!['csv','xlsx','print'].includes(format),journals,related});
        if(format==='xlsx') {
          const content=reportWorkbook(report);
          res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':`attachment; filename="${kind}.xlsx"`});
          res.end(content);
        } else if (format==='csv') { res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="${kind}.csv"`});res.end(financialReportCsv(report)); }
        else send(200,report);
        return;
      }
      const operationReport = path.match(/^\/api\/operation-reports\/([a-z_]+)$/);
      if (operationReport && req.method === 'GET') {
        const records=db.prepare('SELECT * FROM records WHERE archived=0 ORDER BY id').all().map(recordFromRow);
        const csv=url.searchParams.get('format')==='csv';
        const report=buildOperationReport(records,operationReport[1],Object.fromEntries(url.searchParams),{paginate:!csv});
        if(csv){const content=operationReportCsv(report);res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="local_${operationReport[1]}.csv"`});res.end(content);}
        else send(200,report);
        return;
      }
      const imp=path.match(/^\/api\/import\/([a-z0-9_]+)$/);
      if (imp && req.method==='POST') {
        const def=modelDefinition(imp[1]),model=def.recordModel || imp[1],body=await readBody(req);
        if (!Array.isArray(body.records) || !body.records.length || body.records.length>500) fail(422,'Import 1–500 records at a time.');
        if(imp[1]==='add_a_bank_account'||model==='lock_dates'||def.workflowOnly)fail(422,'Use the menu workflow to create these records.');
        const records=transaction(db,()=>body.records.map(v=>insert(model,aliasValues(imp[1],v),user)));send(201,{records,count:records.length});return;
      }
      const manifestJobs = path.match(/^\/api\/records\/manifest\/(\d+)\/(jobs|link-jobs)$/);
      if (manifestJobs) {
        const manifestId = Number(manifestJobs[1]);
        const linked = () => db.prepare("SELECT * FROM records WHERE archived=0 AND model IN ('export_jobs','import_jobs','consolidations') AND CAST(json_extract(data,'$.\"Manifest ID\"') AS INTEGER)=? ORDER BY id DESC").all(manifestId).map(recordFromRow);
        if (req.method === 'GET' && manifestJobs[2] === 'jobs') {
          const manifest = find('manifest', manifestId), jobs = linked();
          send(200,{manifest, jobs, totals:summarizeManifest(jobs)}); return;
        }
        if (req.method !== 'POST' || manifestJobs[2] !== 'link-jobs') fail(405, 'Method not allowed.');
        requireImplemented(modelDefinition('manifest'));
        const body = await readBody(req), link = body.link || [], unlink = body.unlink || [];
        if (!Array.isArray(link) || !Array.isArray(unlink) || !link.length && !unlink.length || link.length+unlink.length > 500) fail(422, 'Select 1–500 job links to change.');
        const seen = new Set();
        for (const item of [...link, ...unlink]) {
          if (!item || !['export_jobs','import_jobs','consolidations'].includes(item.model) || !Number.isInteger(item.id) || item.id < 1 || !Number.isInteger(item.version)) fail(422, 'Invalid job reference.');
          const key = item.model+':'+item.id;
          if (seen.has(key)) fail(422, 'A job can occur only once in a link request.');
          seen.add(key);
        }
        const result = transaction(db, () => {
          const manifest = find('manifest', manifestId);
          checkVersion(manifest, body.version);
          if (manifest.archived) fail(409, 'Archived manifests are read-only.');
          for (const [items, adding] of [[link, true], [unlink, false]]) for (const item of items) {
            const job = find(item.model, item.id);
            checkVersion(job, item.version);
            if (job.archived) fail(409, 'Archived jobs cannot be linked.');
            const values = structuredClone(job.values), current = Number(values['Manifest ID'] || 0);
            if (adding && current && current !== manifestId) fail(409, 'A selected job belongs to another manifest. Unlink it there first.');
            if (!adding && current !== manifestId) fail(409, 'The selected job is no longer linked to this manifest.');
            if (adding) { values['Manifest ID'] = manifestId; values.Manifest = manifest.values['Tran #'] || manifest.number; if (item.model === 'consolidations') values['Job Manifest'] = values.Manifest; }
            else { delete values['Manifest ID']; delete values.Manifest; if (item.model === 'consolidations') delete values['Job Manifest']; }
            save(job, values);
            audit(job.id, user, 'manifest', `${adding ? 'Linked to' : 'Unlinked from'} ${manifest.number}`);
          }
          const jobs = linked(), totals = summarizeManifest(jobs);
          const updated = save(manifest, {...manifest.values, ...totals});
          audit(manifestId, user, 'manifest', `Linked ${link.length} and unlinked ${unlink.length} jobs`);
          return {manifest:updated, jobs, totals};
        });
        send(200, result); return;
      }
      const match=path.match(/^\/api\/records\/([a-z0-9_]+)(?:\/(\d+|export))?(?:\/(transition|archive|restore|note|activity|convert|attachments))?$/);
      if (!match) fail(404,'Endpoint not found.');
      const [,requestedModel,id,action]=match,def=modelDefinition(requestedModel),model=def.recordModel || requestedModel;
      const principalOnly=requestedModel==='principals';
      if(model==='lock_dates' && mutating && (user.role!=='admin'||action))fail(403,'An administrator can update the lock date from the Lock Dates screen.');
      if (id==='export' && req.method==='GET') {
        const filter=collectionQuery(model,def,url.searchParams,user,principalOnly);
        const rows=db.prepare(`SELECT * FROM records WHERE ${filter.where} ORDER BY ${filter.order}`).all(...filter.args,...filter.orderArgs).map(recordFromRow).map(invoiceBalance);
        const cols=[...new Set(['Number','State',...(def.columns || [])])];
        const cell=value=>{let text=String(value??'');if (/^[\s]*[=+\-@]/.test(text)) text="'"+text;return '"'+text.replaceAll('"','""')+'"';};
        const csv=[cols,...rows.map(r=>cols.map(key=>recordValue(r,key)))].map(row=>row.map(cell).join(',')).join('\r\n');
        res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="${requestedModel}.csv"`});res.end('\uFEFF'+csv);return;
      }
      if (!id && req.method==='GET') {
        const page=Math.max(1,Math.min(100000,parseInt(url.searchParams.get('page'))||1)), limit=Math.max(1,Math.min(200,parseInt(url.searchParams.get('limit'))||80));
        const filter=collectionQuery(model,def,url.searchParams,user,principalOnly);
        if (filter.group) {
          const {expression,params}=filter.group;
          const from=`FROM records WHERE ${filter.where}`;
          const total=db.prepare(`SELECT count(DISTINCT ${expression}) AS n ${from}`).get(...params,...filter.args).n;
          const groups=db.prepare(`SELECT ${expression} AS value, count(*) AS count ${from} GROUP BY 1 ORDER BY 1 COLLATE NOCASE, 1 LIMIT ? OFFSET ?`)
            .all(...params,...filter.args,limit,(page-1)*limit);
          send(200,{records:[],groups,total,page,limit});return;
        }
        const total=db.prepare(`SELECT count(*) AS n FROM records WHERE ${filter.where}`).get(...filter.args).n;
        const records=db.prepare(`SELECT * FROM records WHERE ${filter.where} ORDER BY ${filter.order} LIMIT ? OFFSET ?`).all(...filter.args,...filter.orderArgs,limit,(page-1)*limit).map(recordFromRow).map(invoiceBalance);
        send(200,{records,total,page,limit});return;
      }
      if (!id && req.method==='POST') {
        if(def.workflowOnly)fail(422,'Use the originating document to create this record.');
        const body=await readBody(req);
        const values=aliasValues(requestedModel,body.values);
        const record=transaction(db,()=>{
          if(requestedModel==='add_a_bank_account') {
            const bank=validateValues(values,def);
            bank['Account Number']=String(bank['Account Number']).trim();
            if(bank.Journal) {
              const journals=db.prepare("SELECT * FROM records WHERE model='journals' AND archived=0").all().map(recordFromRow)
                .filter(row=>row.values.Type==='Bank'&&row.values['Journal Name']===bank.Journal);
              if(journals.length!==1)fail(422,'Select a unique active Bank journal.');
              bank.Company=journals[0].values.Company || '';
              bank.Currency=journals[0].values.Currency || '';
              bank['Journal ID']=journals[0].id;
            }
            const duplicate=db.prepare(`SELECT id FROM records WHERE model='bank_accounts' AND
              json_extract(data,'$."Account Number"')=? COLLATE NOCASE AND coalesce(json_extract(data,'$.Bank'),'')=? COLLATE NOCASE`)
              .get(bank['Account Number'],String(bank.Bank || '').trim());
            if(duplicate)fail(409,'This account number already exists for the selected bank.');
            return insert(model,bank,user);
          }
          return insert(model,values,user);
        });
        send(201,record);return;
      }
      if (!id || id==='export') fail(405,'Method not allowed.');
      const record=find(model,Number(id));
      if(principalOnly&&!isPrincipal(record.values))fail(404,'Principal not found.');
      if (!action && req.method==='GET') {send(200,record);return;}
      if (action==='activity' && req.method==='GET') {send(200,{activity:db.prepare('SELECT activity.id,kind,body,created_at AS createdAt,users.name AS author FROM activity JOIN users ON users.id=activity.user_id WHERE record_id=? ORDER BY activity.id DESC').all(record.id)});return;}
      if (action==='attachments' && req.method==='GET') {send(200,{attachments:db.prepare('SELECT id,name,size,type,created_at AS createdAt FROM attachments WHERE record_id=? ORDER BY id DESC').all(record.id)});return;}
      requireImplemented(def);
      if (action==='restore' && req.method==='POST') {
        const body=await readBody(req);
        checkVersion(record,body.version);
        if (!record.archived) fail(409,'This record is already active.');
        const restored=transaction(db,()=>{
          db.prepare('UPDATE records SET archived=0,version=version+1,updated_at=? WHERE id=?').run(now(),record.id);
          audit(record.id,user,'restore','Record restored');
          return find(model,record.id);
        });
        send(200,restored);return;
      }
      if (record.archived) fail(409,'Archived records are read-only.');
      if (action==='attachments' && req.method==='POST') {
        const body=await readBody(req,8*1024*1024);
        if (typeof body.name!=='string' || !body.name.trim() || body.name.length>255 || /[\\/\x00-\x1f]/.test(body.name)) fail(422,'Use a simple file name of 1–255 characters.');
        const allowed={'.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.txt':'text/plain','.csv':'text/csv','.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'};
        const type=allowed[extname(body.name).toLowerCase()];
        if (!type || body.type!==type) fail(422,'Allowed files: PDF, PNG, JPEG, TXT, CSV, XLSX or DOCX with a matching file type.');
        if (typeof body.data!=='string' || !body.data.length || body.data.length%4!==0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.data)) fail(422,'Invalid attachment data.');
        const bytes=Buffer.from(body.data,'base64');
        if (bytes.length>5*1024*1024) fail(413,'Attachments must be at most 5 MB.');
        if ((type==='application/pdf' && bytes.subarray(0,5).toString()!=='%PDF-') || (type==='image/png' && bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a') || (type==='image/jpeg' && bytes.subarray(0,3).toString('hex')!=='ffd8ff') || (/officedocument/.test(type) && bytes.subarray(0,4).toString('hex')!=='504b0304')) fail(422,'File contents do not match the declared type.');
        const attachment=transaction(db,()=>{const date=now(), result=db.prepare('INSERT INTO attachments(record_id,name,type,size,data,created_at) VALUES(?,?,?,?,?,?)').run(record.id,body.name,type,bytes.length,bytes,date);audit(record.id,user,'attachment',`Attached ${body.name}`);return {id:Number(result.lastInsertRowid),name:body.name,type,size:bytes.length,createdAt:date};});
        send(201,attachment);return;
      }
      if (action==='note' && req.method==='POST') {const body=await readBody(req);if (typeof body.body!=='string' || !body.body.trim() || body.body.length>10000) fail(422,'Write a note of 1–10000 characters.');audit(record.id,user,'note',body.body.trim());send(201,{ok:true});return;}
      const body=await readBody(req);
      if (action==='convert' && req.method==='POST') {
        if (!/booking/.test(model)) fail(422,'Only bookings can become jobs.');
        const existing=db.prepare('SELECT job_id FROM conversions WHERE booking_id=?').get(record.id);
        if (existing) {send(200,find('export_jobs',existing.job_id));return;}
        checkVersion(record,body.version); if (record.state!=='Approved') fail(422,'Only an approved booking can become a job.');
        const job=transaction(db,()=>{
          const v={...record.values,lines:structuredClone(record.values.lines || {}),'Pre Booking':record.number,'Pre Booking ID':record.id,'Job Date':record.values.Date || record.createdAt.slice(0,10),'Job Type':record.values['Shipment Job Type'],Responsible:record.values.Responsible || record.values['Booking Approver'] || user.name,'Port Of Loading':record.values['Origin Port'],'Port Of Discharge':record.values['Destination Port']};
          v.lines['Container Detail']=(record.values.lines?.['Container Details'] || []).map(row=>({...row,Container:row['Container Number'],'Size/Type':row['Container Type']}));
          v.lines.Parties ||= [];
          if (v.Customer && !v.lines.Parties.some(row=>row['Party Type']==='Customer')) v.lines.Parties.unshift({'Party Type':'Customer',Party:v.Customer,'Party Address':v.Address || ''});
          const vessel=record.values.lines?.['Vessel Details']?.[0];
          if (vessel) Object.assign(v,{Vessel:vessel.Vessel,'Shipping Line':vessel.Carrier,'Voyage No':vessel['Voyage Number']});
          delete v['Service Job ID'];
          const created=insert('export_jobs',v,user);db.prepare('INSERT INTO conversions(booking_id,job_id) VALUES(?,?)').run(record.id,created.id);save(record,{...record.values,'Service Job ID':created.id});audit(record.id,user,'conversion',`Created ${created.number}`);return created;
        });send(201,job);return;
      }
      checkVersion(record,body.version);
      if (!action && req.method==='PUT') {
        if(def.readOnlyStates?.includes(record.state))fail(422,'This record is locked in its current status.');
        if ((isFinancialModel(model) || model==='journal_entries') && record.state!=='Draft') fail(422,'Posted accounting documents cannot be edited.');
        if (model==='charges_tariff' && record.state==='Approved') fail(422,'Unapprove this tariff before editing its rates.');
        if(['export_jobs','import_jobs','consolidations'].includes(model)) {
          if(String(body.values?.['Manifest ID'] || '')!==String(record.values['Manifest ID'] || ''))fail(422,'Use the manifest Jobs action to change its job links.');
          if(record.values['Manifest ID']) {
            body.values.Manifest=record.values.Manifest;
            if(model==='consolidations')body.values['Job Manifest']=record.values['Job Manifest'];
          }
        }
        if(model==='manifest' && body.values && typeof body.values==='object' && !Array.isArray(body.values))for(const name of def.computed || [])body.values[name]=record.values[name] || 0;
        const input=model==='container_movements' ? movement(body.values,user,record.values) : aliasValues(requestedModel,body.values);
        const recordDef=def.recordModel?modelDefinition(model):def;
        let values=financialDraft(model,validateValues(input,recordDef),recordDef);
        if(model==='chart_of_accounts')saveChartAccount(db,values,record.id);
        if(model==='maintenance')validateInspection(values);
        if(model==='edi_template'&&values.Active===true)compileEdiTemplate(values,getCatalog().models);
        if(model==='security_deposit')values=sanitizeDeposit(values);
        if(model==='automatic_transfer')validateTransfer(values);
        if(model==='principal_soa_summary')values.lines={'Principal SOA Summary':[]};
        if(['security_deposit','principal_soa_summary'].includes(model))values['Ref No#']=record.number;
        if (record.values['Service Job ID']) values['Service Job ID']=record.values['Service Job ID'];
        const updated=transaction(db,()=>{const r=save(record,values);audit(r.id,user,'update','Record updated');return r;});send(200,updated);return;
      }
      if (action==='archive' && req.method==='POST') {
        if(def.readOnlyStates?.includes(record.state))fail(422,'This record is locked in its current status.');
        if ((isFinancialModel(model) || model==='journal_entries') && record.state==='Posted') fail(422,'Posted documents cannot be archived.');
        transaction(db,()=>{const changed=db.prepare('UPDATE records SET archived=1,version=version+1,updated_at=? WHERE id=? AND version=?').run(now(),record.id,record.version);if (!changed.changes) fail(409,'This record changed. Reload before saving.');audit(record.id,user,'archive','Record archived');});send(200,find(model,record.id));return;
      }
      if (action==='transition' && req.method==='POST') {
        if(isFinancialModel(model) && record.state!=='Draft')fail(422,'Posted accounting documents are immutable.');
        const allowed=def.transitions?.[record.state] || [];
        if (typeof body.state!=='string' || !allowed.includes(body.state)) fail(422,`Cannot move from ${record.state} to ${body.state}.`);
        let values=validateValues(record.values,def);
        if(model==='bookings' && body.state==='CRO Generated')values['CRO No']=releaseNumber(record);
        if(['export_jobs','import_jobs'].includes(model) && body.state==='HBL Generated')values['House BL No']=billNumber(record);
        if(model==='charges_tariff' && body.state==='Approved')validateTariff(values,{requireRates:true});
        if(body.state==='Posted' && (isFinancialModel(model)||model==='journal_entries')) {
          const journals=activeJournalRows();
          if(isFinancialModel(model))values=postFinancialDocument(model,values,def,journals);
          else {
            delete values['Posted Journal ID'];
            values=postJournalEntry(values,chartRows());
          }
          values['Posted Journal Type']=(isPaymentModel(model)?values['Posted Journal Type']:null) || journalType(journals,model,values.Journal,values.Company);
        }
        const updated=transaction(db,()=>{
          if(body.state==='Posted'&&(isFinancialModel(model)||model==='journal_entries'))checkPostingDate(values.lines['Journal Items'][0]?.Date);
          const r=save(record,values,body.state);audit(r.id,user,'status',`${record.state} → ${body.state}${body.reason ? ': '+String(body.reason).slice(0,1000) : ''}`);return r;
        });send(200,updated);return;
      }
      fail(405,'Method not allowed.');
    } catch (error) {
      if (!error.status) console.error(error);
      if (!res.headersSent) send(error.status || 500,{error:error.status ? error.message : 'An unexpected error occurred. Your changes were not saved.'}); else res.end();
    }
  });
  return {server,db,firstPassword,close:()=>new Promise(resolveClose=>server.close(()=>{db.close();resolveClose();}))};
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const portIndex=process.argv.indexOf('--port');
  const port=Number(process.env.PORT || (portIndex>=0 ? process.argv[portIndex+1] : 4173));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('Choose a port between 1 and 65535.');
    process.exit(1);
  }
  const app=createApp();
  app.server.once('error',error=>{
    console.error(error.code==='EADDRINUSE' ? `Port ${port} is already in use. Open the running preview or choose another --port.` : error.message);
    app.db.close();
    process.exitCode=1;
  });
  app.server.listen(port,'127.0.0.1',()=>console.log(`Cargo ERP: http://127.0.0.1:${port}\nLocal sign-in details: ${resolve(root,'data','local-access.txt')}`));
  for (const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>app.close().then(()=>process.exit(0)));
}
