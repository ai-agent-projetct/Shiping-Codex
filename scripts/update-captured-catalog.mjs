// Rebuild the local field definitions from observations of the source's blank forms.
import { readFileSync, writeFileSync } from 'node:fs';
import { movementColumns } from '../tracking.mjs';
import { ediModels } from '../edi-import.mjs';
const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url),'utf8'));
const catalog = read('../public/catalog.json');
const captures = read('../evidence/source-forms.json');
const financeMenus = read('../evidence/finance-menus.json');
const finance = catalog.modules.find(m=>m.id==='accounting');
const ops = catalog.modules.find(m=>m.id==='operations');
const slug = s=>s.toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,'');
const unique = a=>[...new Set(a.filter(Boolean))];
const moneyModels = new Set(['invoices','bills','refunds','receipts','credit_notes','vendor_receipts','vendor_payments','payments']);
const ids = {'Vendor Vendors':'vendors','Vendor Payments':'vendor_payments','Vendor Receipts':'vendor_receipts','Bills':'bills','Refunds':'refunds'};
const financeItems = {
  'Bills':'bills','Refunds':'refunds','Receipts':'vendor_receipts','Payments':'vendor_payments','Products':'products','Vendors':'vendors'
};
const reportIds = {'Profit & Loss':'report_profit_loss','General Ledger':'report_general_ledger','Partner Ledger':'report_partner_ledger','Balance Sheet':'report_balance_sheet','Trial Balance':'report_trial_balance','Tax Report':'report_tax_report'};
function menuGroup(module,label,items) {
  const i=module.menus.findIndex(m=>m.label===label);
  const group={label,items};
  if(i===-1) module.menus.push(group); else module.menus[i]=group;
}
function entry(label,model,url,workingReport=false) {
  catalog.models[model] ||= {title:label,coverage:'menu-only',columns:[],sections:[],tables:[],states:[],required:[]};
  if(workingReport) Object.assign(catalog.models[model],{view:'report',coverage:'local-report',reportProvenance:'Local posted journals. Source report output was not used to establish equivalence.'});
  if(url) catalog.models[model].sourceAction=url.split('#')[1];
  return {label,model};
}
menuGroup(finance,'Vendors',financeMenus.Vendors.map(([label,url])=>entry(label,financeItems[label],url)));
menuGroup(finance,'Reporting',financeMenus.Reporting.map(([label,url])=>entry(label,reportIds[label]||'report_'+slug(label),url,Boolean(reportIds[label]))));
for(const key of ['general_ledger','partner_ledger'])entry(catalog.models[key].title,key,null,true);
menuGroup(ops,'EDI',[entry('Import EDI','edi','#menu_id=308&action=373')]);
Object.assign(catalog.models.edi,{title:'Import EDI',view:'wizard',coverage:'wizard-observed',readOnly:true,
  validationProvenance:'Staging EDI File, EDI Template and Validate were observed. Local XML templates preview explicit mappings and import validated records.'});
Object.assign(catalog.models.container_lines,{view:'report',coverage:'list-observed',readOnly:true,sourceAction:'menu_id=343&action=451',
  validationProvenance:'Staging Container lines requires a Principal in the job Parties list. The local list shows linked container details and can add an active registered container to a job.'});
Object.assign(catalog.models.repair_jobs,{view:'report',coverage:'local-report',readOnly:true,sourceAction:'menu_id=323&action=407',
  reportProvenance:'Staging exposed a Repair Job list and the Repair Request line editor. The local list projects saved child lines and opens their parent request.'});
Object.assign(catalog.models.charge_assignment,{title:'Charge Assignment',view:'wizard',coverage:'wizard-observed',sourceAction:'menu_id=320&action=405',validationProvenance:'Staging filters and job columns observed. Local batch assignment applies supported approved rates and retains manual charges.'});
menuGroup(catalog.modules.find(m=>m.id==='booking'),'Reporting',[entry('CRO Reports','booking_reporting','#menu_id=376&action=516')]);
Object.assign(catalog.models.booking_reporting,{title:'CRO Reports',view:'report',coverage:'report-observed',reportProvenance:'Staging filters inspected. The CSV columns and customer ordering use a local layout.'});
menuGroup(catalog.modules.find(m=>m.id==='maintenance'),'Configuration',['Maintenance Team','Work Centers','Request Type','Check List'].map(n=>entry(n,slug(n))));
menuGroup(catalog.modules.find(m=>m.id==='repair'),'Configuration',[entry('Repair Activity','repair_activity')]);
menuGroup(ops,'Reporting',['Freight Manifest Report','Operation Report','Principal SOA Report','Container Maintainance Report'].map(n=>{
  const item=entry(n,'operation_'+slug(n));
  Object.assign(catalog.models[item.model],{view:'report',coverage:'report-observed',reportProvenance:'Local data. Source warehouse layouts and allocation rules remain unverified.'});
  return item;
}));
const allMenus = catalog.modules.flatMap(m=>m.menus.flatMap(g=>g.items || [g]));
const adminItems=catalog.modules.find(m=>m.id==='administration').menus.flatMap(g=>g.items || [g]);
const adminUrls=new Set(Object.values(read('../evidence/admin-menus.json')).flat().map(row=>row[1]));
for (const [label,list] of Object.entries(read('../evidence/source-lists.json'))) {
  const item=allMenus.find(m=>m.label===label);
  if (!item || catalog.models[item.model].coverage==='form-observed') continue;
  Object.assign(catalog.models[item.model],{view:'list',coverage:'list-observed',readOnly:true,columns:list.columns,sections:[{title:list.title,fields:list.columns}],sourceAction:list.url.split('#')[1]});
}
for(const [label,source] of Object.entries(captures)) {
  const group=adminUrls.has(source.url)?adminItems:allMenus;
  const key=ids[label] || group.find(item=>item.label===label)?.model;
  if(!key) continue;
  const def=catalog.models[key];
  const isMoney=moneyModels.has(key);
  const inline=!source.fields.length && !source.tabs.length && source.tables.length===1;
  const columns=unique(source.columns.length?source.columns:inline?source.tables[0]:[]);
  let fields=unique(inline?columns:source.fields);
  if(key==='vendors') fields=unique([...catalog.models.contacts.sections[0].fields,...fields.filter(x=>!['Individual','Company'].includes(x))]);
  if(isMoney) fields=unique([...fields.filter(x=>!['Send','Receive','Vendor Credit Note'].includes(x)),'Currency']);
  if(key==='charges_tariff') fields=unique(['Tariff Type',...fields.filter(x=>!['Buy Tariff','Sell Tariff'].includes(x)),'Valid to']);
  let sections=[{title:source.title,fields}];
  if(key==='charges_tariff'){
    const start=fields.indexOf('Origin Country');
    sections=[{title:'General',fields:fields.slice(0,start).concat('Valid to').filter((s,i,a)=>a.indexOf(s)===i)},{title:'Location',fields:fields.slice(start).filter(x=>x!=='Valid to')}];
  }
  const tables=[];
  function addTable(title,columns,tab) {
    tables.push({title,columns:unique(columns),...(tab?{tab}:{})});return title;
  }
  if(!inline) for(const [i,cols] of source.tables.entries()) addTable(source.sections.at(-1)||source.title+' lines'+(i?' '+(i+1):''),cols);
  const tabContent={};
  for(const [tab,content] of Object.entries(source.tabContent)) {
    const tabFields=unique(content.fields.filter(f=>f!=='Total'));
    const tabTables=content.tables.map((cols,i)=>addTable(content.tables.length===1?tab:tab+' '+(i+1),cols,tab));
    if(tabFields.length||tabTables.length)tabContent[tab]={fields:tabFields,tables:tabTables};
  }
  const states=isMoney?['Draft','Posted']:key==='charges_tariff'?['Draft','Approved','Unapproved']:source.states.slice().reverse();
  Object.assign(def,{
    title:source.title,prefix:def.prefix||key.toUpperCase(),coverage:inline?'inline-editor-observed':'form-observed',
    view:key==='vendors'?'kanban':'list',columns:columns.length?columns:unique(fields.slice(0,5)),inlineEdit:inline,
    sections,tables,tabs:source.tabs,tabContent,required:unique(source.required),actions:source.actions,
    states,transitions:isMoney?{Draft:['Posted'],Posted:[]}:key==='charges_tariff'?{Draft:['Approved'],Approved:['Unapproved'],Unapproved:['Approved']}:{},
    sourceAction:source.url.split('#')[1],validationProvenance:'Visible required-field markers. Additional local posting and validation rules are documented separately.'
  });
  if(isMoney) def.defaults={...def.defaults,Currency:'PKR',...(['payments','vendor_payments'].includes(key)?{'Payment Type':key==='payments'?'Receive':'Send'}:{})};
  if(key==='vendors')def.defaults={...catalog.models.contacts.defaults,'Party Types':'Vendor'};
  if(key==='check_list')def.sections[0].fields=fields.filter(f=>!['Interior','Exterior'].includes(f));
  if(key==='journal_entries') {
    def.transitions={Draft:['Posted'],Posted:[]};
    def.defaults={Currency:'PKR'};
    def.sections[0].fields=unique([...fields.filter(f=>!['Bank','Cash'].includes(f)),'Company','Currency']);
    def.fieldTypes={Debit:'money',Credit:'money'};
  }
}
const ediTemplate=catalog.models.edi_template;
Object.assign(ediTemplate,{required:['Template Name','Short Code','Model','Modes'],
  defaults:{Modes:'XML',Active:false},fieldTypes:{Active:'boolean','Namespace Prefixes':'text-area'},
  choices:{Modes:['XML'],Model:Object.values(ediModels),'Find based on':['XPath','Constant']},
  validationProvenance:'Staging template fields were inspected. Local active templates use editable destination fields, explicit XML paths and a unique record key.'});
ediTemplate.sections[0].fields=unique([...ediTemplate.sections[0].fields,'Record Key XPath','Namespace Prefixes']);
ediTemplate.tables.find(table=>table.title==='Template Maps').columns=['Field Map','Find based on','XPath','Table','Row XPath'];
ediTemplate.tabContent['Template Maps'].fields=[];
Object.assign(catalog.models.json_spec_importer,{view:'wizard',coverage:'wizard-observed',readOnly:true,sourceAction:'menu_id=263&action=331',
  validationProvenance:'Staging Json Exported File input was observed. The local importer validates JSON against editable Product JSON Specifications fields.'});
const workbookSchemas=read('../evidence/accounting-export-schema.json').files;
const exportSheet=name=>workbookSchemas.find(file=>file.file===name)?.sheets[0];
const chart=exportSheet('Account (account.account).xlsx');
const chartColumns=chart.columns.map(col=>col.header);
Object.assign(catalog.models.chart_of_accounts,{
  coverage:'export-observed',view:'list',readOnly:false,columns:chartColumns,
  required:['Code','Account Name','Type','Company'],sections:[{title:'Account details',fields:chartColumns}],
  choices:{Type:chart.choices.Type},fieldTypes:{'Allow Reconciliation':'boolean','Security Deposit Account':'boolean','Opening Debit':'money','Opening Credit':'money'},
  validationProvenance:'Column names and type choices verified from the export. Local account setup validates code uniqueness within each company.'
});
const opening=exportSheet('Account (account.account) (2).xlsx');
Object.assign(catalog.models.opening_balance_of_chart_of_account,{
  sourceAction:'menu_id=190&action=276',recordModel:'chart_of_accounts',coverage:'inline-editor-observed',view:'list',inlineEdit:true,
  columns:[...opening.columns.map(col=>col.header),'Company'],required:['Code','Account Name','Type','Company'],
  fieldTypes:catalog.models.chart_of_accounts.fieldTypes,choices:{Type:chart.choices.Type},
  validationProvenance:'The staging inline editor and Setup action were observed. Opening amounts are saved as local draft values on the same chart accounts.'
});
const journal=exportSheet('Journal (account.journal).xlsx');
Object.assign(catalog.models.journals,{columns:journal.columns.map(col=>col.header),choices:{Type:journal.choices.Type}});
const journalTab=catalog.models.journals.tabContent['Journal Entries'];
journalTab.fields=unique([...journalTab.fields,'Default Account']);
const journalItem=exportSheet('Journal Item (account.move.line) (19).xlsx');
for(const key of ['sales','purchases','bank_and_cash','miscellaneous']) {
  Object.assign(catalog.models[key],{view:'report',coverage:'local-report',columns:journalItem.columns.map(col=>col.header),reportProvenance:'Journal-item export columns with local posted entries. The original export values remain separate.'});
}
function observedMaster(key,sourceAction,columns,fields,required,settings={}) {
  const def=catalog.models[key];
  Object.assign(def,{sourceAction,coverage:'form-observed',view:'list',columns,sections:[{title:def.title,fields}],required,...settings});
}
const termFields=['Name','Content'];
observedMaster('invoice_terms_condition','menu_id=192&action=279',['Name'],termFields,termFields,{fieldTypes:{Content:'text-area'}});
const sequenceFields=['Code','Account Type','Company'];
observedMaster('chart_of_account_sequence','menu_id=332&action=414',sequenceFields,sequenceFields,sequenceFields,{choices:{'Account Type':chart.choices.Type}});
observedMaster('analytic_items','menu_id=180&action=135',['Date','Description','Analytic Account','Partner','Company','Amount'],[
  'Description','Analytic Account','Tags','Ref.','Partner','Date','Company','Amount','Quantity','Product','Unit of Measure','Financial Account','Journal Item'
],['Description','Analytic Account','Date','Company','Amount'],{fieldTypes:{Date:'date',Amount:'signed-money'}});
const formatFields=['Name','Thousands Separator','Decimals Separator','Encoding','Delimiter','Text qualifier','Timestamp Format','File does not contain header line'];
const mappingColumns=['Timestamp Column','Currency Column','Amount Column','Debit amount column','Credit amount column','Balance Column','Original Currency Column','Original Amount Column','Debit/credit column','Unique transaction ID column','Description Column','Notes Column','Reference Column','Partner Name Column','Bank Name Column','Bank Account Column'];
observedMaster('statement_sheet_mappings','menu_id=339&action=421',['Name'],formatFields,['Name','Timestamp Format','Timestamp Column'],{
  sections:[{title:'File format',fields:formatFields},{title:'Columns',fields:mappingColumns}],
  fieldTypes:{'File does not contain header line':'boolean'},
  choices:{'Thousands Separator':['dot (.)','comma (,)','none'],'Decimals Separator':['dot (.)','comma (,)','none'],Encoding:['UTF-8','UTF-8 (with BOM)','UTF-16','UTF-16 (with BOM)','Western (Windows-1252)','Western (Latin-1 / ISO 8859-1)','Central European (Latin-2 / ISO 8859-2)','Baltic (Latin-4 / ISO 8859-4)','Traditional Chinese (big5)','Unified Chinese (gb18030)','Japanese (Shift JIS)','Cyrillic (Windows-1251)','Cyrillic (KOI8-R)','Cyrillic (KOI8-U)'],Delimiter:['dot (.)','comma (,)','semicolon (;)','tab','space','N/A']},
  defaults:{'Timestamp Format':'YYYY-MM-DD','Thousands Separator':'none','Decimals Separator':'dot (.)',Encoding:'UTF-8',Delimiter:'comma (,)','Text qualifier':'"'}
});
observedMaster('reconciliation_models','menu_id=165&action=237',['Name','Type','Auto-validate'],['Name','Type','To Check','Auto-validate','Journals Availability'],['Name','Type'],{
  choices:{Type:['Button to generate counterpart entry','Rule to suggest counterpart entry','Rule to match invoices/bills']},fieldTypes:{'To Check':'boolean','Auto-validate':'boolean'},
  tables:[{title:'Counterpart Entries',columns:['Account','Amount Type','Amount','Journal Item Label']}],
  validationProvenance:'Blank source form and rule types observed. This screen saves rules for review. Matching and automatic validation are separate workflows.'
});
observedMaster('lock_dates','menu_id=371&action=504',['Journal Entry Lock Date'],['Journal Entry Lock Date'],[],{
  view:'settings',fieldTypes:{'Journal Entry Lock Date':'date'},validationProvenance:'The staging dialog exposes Journal Entry Lock Date. The local administrator can lock posting through that date for the workspace.'
});
observedMaster('add_a_bank_account','menu_id=164&action=243',[],['Account Number','Bank','Bank Identifier Code','Journal','Account Holder'],['Account Number','Account Holder'],{
  view:'create',recordModel:'bank_accounts',saveDestination:'bank_accounts',validationProvenance:'The staging Create a Bank Account wizard was inspected. A local account holder is required for the shared bank-account directory.'
});
Object.assign(catalog.models.import_statement,{sourceAction:'menu_id=337&action=419',coverage:'wizard-observed',view:'wizard',
  validationProvenance:'Staging upload wizard observed. Local import supports mapped UTF-8 delimited files and previews duplicate transaction IDs.'});
Object.assign(catalog.models.reconciliation,{sourceAction:'menu_id=340&action=425',coverage:'local-workflow',view:'wizard',
  validationProvenance:'Staging reconciliation controls observed. The local workflow links each statement transaction to one posted bank line in the same journal, amount and currency.'});
const exportColumns=file=>exportSheet(file).columns.map(col=>col.header);
observedMaster('automatic_transfer','menu_id=384&action=558',exportColumns('Account Automatic Transfer (account.transfer.config).xlsx'),
  ['Name','Company','Start Date','End Date','Frequency','Journal','Currency'],['Name','Company','Start Date','Frequency','Journal','Currency'],{
    states:['Disabled','Active'],choices:{Frequency:['Monthly','Quarterly','Yearly']},defaults:{Frequency:'Monthly',Currency:'PKR'},
    fieldTypes:{'Start Date':'date','End Date':'date'},readOnlyStates:['Active'],
    tables:[{title:'Source Accounts',columns:['Account','Code','Account Name','Type'],computed:['Code','Account Name','Type']},
      {title:'Automated Transfer',columns:['Destination Account','Percent (%)'],fieldTypes:{'Percent (%)':'number'}}],
    validationProvenance:'Activate and Disable are based on staging. Active local rules can generate one reviewable journal draft for a period.'
  });
observedMaster('security_deposit','menu_id=289&action=356',exportColumns('Security Deposit (security.deposit).xlsx'),
  ['Ref No#','Deposit Type','Partner','Service Job','House BL No','Journal','Payment Method','Cheque Number','Cheque Date','Deposit Account','Currency','Company','Deposit Amount','Deposit Date','Memo','Remarks',
    'Deposit in Bank Date','Received Amount','Received Date','Adjusted Amount','Refundable Amount','Refunded Amount','Refunded Date','Refunded Account Move'],
  ['Deposit Type','Partner','Journal','Payment Method','Deposit Account','Currency','Company','Deposit Amount','Deposit Date'],{
    states:['Draft','Confirmed','Posted','Refunded'],readOnlyStates:['Confirmed','Posted','Refunded'],
    defaults:{'Deposit Type':'Receive','Payment Method':'Manual',Currency:'PKR'},
    choices:{'Deposit Type':['Receive','Paid'],'Payment Method':['Manual','Cheque']},
    fieldTypes:{'Deposit Amount':'money','Deposit Date':'date','Cheque Date':'date'},
    computed:['Ref No#','House BL No','Deposit in Bank Date','Received Amount','Received Date','Adjusted Amount','Refundable Amount','Refunded Amount','Refunded Date','Refunded Account Move'],
    tables:[{title:'Received Payment Details',readOnly:true,columns:['Received Cheque Number','Received Cheque Date','Payer','Memo','Amount','Payment Status','Journal']},
      {title:'Refunded Payment Details',readOnly:true,columns:['Refunded Cheque Number','Refunded Cheque Date','Pay To','Memo','Amount','Journal']}],
    validationProvenance:'Staging inputs and actions were inspected. The local workflow posts balanced journal entries to configured accounts.'
  });
observedMaster('pdc_payments','menu_id=333&action=416',exportColumns('PDC Payment (pdc.payment).xlsx'),
  ['Invoice','Cheque Number','Cheque Ref','Payment','Payment Journal','Partner','Payment amount','Payment Date','Cheque Date','Clearing Date','Currency','Company'],[],{
    states:['Registered','Returned','Deposited','Bounced','Done'],workflowOnly:true,readOnlyStates:['Registered','Returned','Deposited','Bounced','Done'],
    validationProvenance:'The staging list had no Create button. Locally, register a cheque on a posted invoice or bill and clear it from PDC Payments.'
  });
observedMaster('principal_soa_summary','menu_id=380&action=521',exportColumns('Accounting Principal SOA Summary (account.principal.soa.summary).xlsx'),
  ['Ref No#','Date','From Date','To Date','Vessel','Voyage No','Principal','Company','Shipment Type','Based On'],['Date','From Date','To Date','Shipment Type','Based On'],{
    states:['Draft','Generated'],readOnlyStates:['Generated'],computed:['Ref No#'],
    choices:{'Shipment Type':['Import','Export','All'],'Based On':['Arrival/Sailing Date','Job Date']},defaults:{'Shipment Type':'All','Based On':'Job Date'},
    fieldTypes:{Date:'date','From Date':'date','To Date':'date'},tabs:['Principal SOA Summary'],
    tables:[{title:'Principal SOA Summary',readOnly:true,columns:['Type','Principal','Company','Currency','Payable','Receivable','Net Payable/Receivable','Margin','Detention Commission','Commission','Net Balance']}],
    validationProvenance:'The source filter and summary columns were inspected. Local totals use posted invoices and bills explicitly linked to jobs and principal parties.'
  });
const principal=catalog.models.contacts;
Object.assign(catalog.models.principals,{
  ...principal,title:'Principal',recordModel:'contacts',view:'list',coverage:'form-observed',sourceAction:'menu_id=224&action=304',
  defaults:{...principal.defaults,'Party Types':'Principal'},
  columns:['Name','Phone','Email','Salesperson','Next Activity','City','Country','Company']
});
catalog.choices['Payment Type']=['Send','Receive'];
catalog.choices['Tariff Type']=['Buy Tariff','Sell Tariff'];
if(catalog.models.check_list) catalog.models.check_list.choices={Category:['Interior','Exterior']};
menuGroup(ops,'Tracking',[entry('Container Activity','container_movements')]);
Object.assign(catalog.models.container_movements,{
  title:'Container Activity',prefix:'MOVE',coverage:'inline-editor-observed',view:'list',columns:movementColumns,required:['Service Job','Container Number','Activity Date','Activity','Current Location'],
  sections:[{title:'Container Activity',fields:movementColumns}],computed:['Service Job ID','Manifest','Booking Number','BL Number','Container Size','Vessel','Voyage','Shipper','Created by','Created on'],
  validationProvenance:'The source requires a Principal in the job Parties list. The local editor accepts an existing service job and a job or registry container. Additional requirements are local.'
});
// Tariff editor: source child fields, with explicitly bounded local rate matching.
{
  const tariff=catalog.models.charges_tariff;
  tariff.pricingDefinition=true;
  tariff.defaults={...tariff.defaults,'Tariff Type':'Buy Tariff','Tariff Base':'Normal',Currency:'PKR'};
  tariff.fieldTypes={...tariff.fieldTypes,'Valid From':'date','Valid to':'date','MTY Move':'boolean',Transhipment:'boolean'};
  const line=tariff.tables.find(table=>table.title==='Charges');
  Object.assign(line,{editor:'tariff-rate',dialogFields:['Charges','Measurement Type','Tariff Base'],required:['Charges','Measurement Type','Tariff Base'],rateTable:{title:'Slabs',columns:['Size Type','Commodity','Empty Container','Is HAZ','Commission','Commission Based On','Commission Amount/Percentage','Rate']}});
  catalog.choices['Tariff Base']=['Normal','Slab'];
  catalog.choices['Measurement Type']=['Per Shipment','Per Container'];
  catalog.choices.Operation=catalog.choices['Shipment Type'];
  catalog.choices['Cargo Types']=catalog.choices['Cargo Type'];
  catalog.choices['Size Type']=catalog.choices['Container Type'];
  const booking=catalog.models.bookings;booking.defaults={...booking.defaults,Currency:'PKR'};
  const monetary=booking.sections.find(section=>section.title==='Monetary Details');
  if(monetary && !monetary.fields.includes('Currency'))monetary.fields.push('Currency');
  tariff.matchingProvenance='Local, explicitly selected Approved rates only. Normal Per Shipment uses one unqualified Slabs row; Normal Per Container matches size/commodity/flags. Dates/currencies/routes constrained. Commission, Slab thresholds, transhipment and exchange conversion are unsupported.';
}
writeFileSync(new URL('../public/catalog.json',import.meta.url),JSON.stringify(catalog,null,2)+'\n');
