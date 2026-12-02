import { escape as esc, money, parseCsv } from './logic.mjs';
import { renderManifestJobs, manifestAction } from './manifest.mjs';
import { financeSpecs, isFinancialModel, isPaymentModel, isDocumentModel, currencyOf } from './finance.mjs';
import { renderTariffTable, tariffAction } from './tariffs.mjs';
import { renderRecordCommunication, communicationAction } from './communication.mjs';
import { ledgerWorkflowActions,ledgerWorkflowDetail } from './accounting-workflows.mjs';
import { isSeaJobList } from './job-lists.mjs';
import { hasJobCharge,jobChargeSides } from './job-charge-spec.mjs';

const numericFields = new Set(['Transit Time','Packs','Gross Weight','Net Weight','Volume','Volumetric Weight','Goods Value','Insurance Value','TT(In days)','Exchange Rate','Ex.Rate','Count','TEU','No of Units','Cost Rate per Unit','Sell Rate per Unit','Temperature','Ventilation','Quantity','Price','Taxes','Tax %','Unit Price','Free Days','Log Days','Weight Limit','Year of Manufacturing','Volumetric Divided Value','No of original copy','SR. No.','Amount','Debit','Credit']);
const checkboxFields = new Set(['HAZ?','Is HAZ','Is Refrigerated','Is Oog Container','Is Vendor','Active','Is external Yard','Is Insured','Empty Job','Empty Container','Public Tracking Event','Auto Update Weight & Volume','Mark As Default','All Day','OK','Damaged','Internal Transfer','Terminal Bill','Container wise other charges']);
const computedFields = new Set(['Chargeable','Chargeable (KG)','TEU','Subtotal','Total','Estimated Total Cost','Estimated Total Revenue','Estimated Profit','Estimated Margin Percent','Total Cost','Balance Amount','Outstanding Balance']);
const longFields = new Set(['Description','Remarks','Party Address','Goods Description','Street','Street 2','Address','Terms & Conditions','Terms and conditions','Internal Notes','T & C','MarksnNums','Memo']);
const relations = {Customer:'contacts',Party:'contacts',Shipper:'contacts',Consignee:'contacts',Principal:'contacts','Principal Associated':'contacts',Vendor:'contacts','Origin Port':'ports','Destination Port':'ports','Port Of Loading':'ports','Port Of Discharge':'ports','Via Port':'ports',Container:'container_registry','Container Number':'container_registry','Pre Booking':'bookings','Maintenance Request':'maintenance',Incoterms:'incoterms',Country:'countries','Origin Country':'countries','Destination Country':'countries',City:'cities',Carrier:'carriers','Shipping Line':'carriers','Freight Carrier':'carriers',Vessel:'vessel',Journal:'journals',Product:'products','Company Bank Account':'bank_accounts','Vendor Bank Account':'bank_accounts','Recipient Bank':'bank_accounts'};
const attachmentTypes = {pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',txt:'text/plain',csv:'text/csv',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'};
const icon = code => `<i class="fa" aria-hidden="true">&#x${code};</i>`;
const valuesOf = ctx => ctx.edit ? (ctx.draft ||= {}) : (ctx.record?.values || ctx.draft || {});
const rowsOf = (ctx,title) => valuesOf(ctx).lines?.[title] || [];
const dateType = field => /^(ETD|ATD|ETA|ATA|EDT|ADT|Starting at|Ending At)$/.test(field) ? 'datetime-local' : /date|cut[- ]?off|pickup|delivery/i.test(field) ? 'date' : null;
const scalar = value => Array.isArray(value) ? value.join(', ') : value != null && typeof value==='object' ? JSON.stringify(value) : String(value ?? '');
const isNew = ctx => !ctx.record?.id;

function refRows(ctx,model) {const refs=ctx.refs?.[model];return Array.isArray(refs) ? refs : refs?.records || [];}
const refFields={ports:'Code',incoterms:'Code',container_registry:'Container Number',countries:'Country Name',vessel:'Vessel Name',journals:'Journal Name',products:'Product Name',bank_accounts:'Account Number',maintenance_team:'Team Name',repair_activity:'Activity Name',maintenance:'Subjects'};
function refName(record,model) {return scalar(record.values?.[refFields[model] || 'Name'] || record.values?.Customer || record.number);}
function choices(ctx,field) {
  const result=[...(ctx.def.choices?.[field] || ctx.catalog?.choices?.[field] || [])];
  if(['Account','Default Account','Destination Account','Deposit Account'].includes(field)) {
    const company=scalar(valuesOf(ctx).Company);
    result.push(...refRows(ctx,'chart_of_accounts').filter(record=>(!company||record.values.Company===company)&&(field!=='Deposit Account'||record.values['Security Deposit Account'])).map(({values})=>`${values.Code} - ${values['Account Name']}`));
  }
  const workflowReference={'Request Type':'request_type',Team:'maintenance_team'};
  if(field==='Activity')workflowReference.Activity=ctx.model==='repairs'?'repair_activity':'container_activity';
  if(workflowReference[field])result.push(...refRows(ctx,workflowReference[field]).map(row=>refName(row,workflowReference[field])));
  if (field==='Service Job') result.push(...['export_jobs','import_jobs'].flatMap(model=>refRows(ctx,model).map(r=>r.number)));
  if (ctx.model==='container_movements' && field==='Container Number') {
    const job=['export_jobs','import_jobs'].flatMap(model=>refRows(ctx,model)).find(r=>r.number===valuesOf(ctx)['Service Job']);
    result.push(...(job?.values.lines?.['Container Detail'] || []).map(row=>row.Container));
  }
  const model=relations[field];
  if (model) result.push(...refRows(ctx,model).filter(r=>field!=='Journal'||ctx.model!=='add_a_bank_account'||r.values.Type==='Bank').map(r=>refName(r,model)));
  if(field==='Bank')result.push(...refRows(ctx,'banks').map(r=>r.values.Name));
  if(field==='Parent Category'&&ctx.model==='contact_tags')result.push(...refRows(ctx,'contact_tags').filter(r=>r.id!==ctx.record?.id).map(r=>r.values['Tag Name']));
  if(field==='Analytic Account')result.push(...refRows(ctx,'analytic_accounts').map(r=>r.values['Analytic Account']));
  if (/Country$/.test(field)) result.push(...['contacts','ports'].flatMap(key=>refRows(ctx,key).map(r=>r.values?.Country || '')));
  if (['From Location','To Location','Place','Place of Receipt','On Board Place','Place of Issue'].includes(field)) result.push(...['bookings','export_jobs'].flatMap(key=>refRows(ctx,key).flatMap(r=>[r.values?.Origin || '',r.values?.Destination || ''])));
  if (['Container No','Empty Container Reference'].includes(field)) result.push(...refRows(ctx,'container_registry').map(r=>refName(r,'container_registry')));
  if (field==='Booking Approver' || field==='Requested By' || field==='Responsible' || field==='Organizer') result.push(ctx.user?.name || '');
  return [...new Set(result.filter(Boolean))];
}
function relationDisplay(ctx,field,value) {
  const model=relations[field], record=model && model!==ctx.model && refRows(ctx,model).find(row=>refName(row,model)===scalar(value));
  return record ? `<a href="#" data-action="form-related" data-model="${esc(model)}" data-id="${record.id}">${esc(scalar(value))}</a>` : esc(scalar(value));
}
function dataAttrs(attributes) {return Object.entries(attributes).map(([key,value])=>`data-${key}="${esc(value)}"`).join(' ');}

function input(ctx,field,value,attributes={}) {
  const attrs=dataAttrs(attributes), name=esc(field), raw=scalar(value), required=(ctx.def.required || []).includes(field) && attributes.field;
  const declaredType=ctx.def.fieldTypes?.[field] || ctx.def.tables?.find(t=>t.title===attributes.table)?.fieldTypes?.[field];
  const type=declaredType==='boolean' || checkboxFields.has(field) ? 'checkbox' : dateType(field) || (declaredType==='date' ? 'date' : ['number','integer','money','signed-money'].includes(declaredType) || numericFields.has(field) ? 'number' : field==='Email' ? 'email' : 'text');
  const options=choices(ctx,field), list=`choices-${encodeURIComponent(field).replace(/%/g,'-')}`;
  const cls=`${required ? 'required ' : ''}${options.length ? 'relation' : ''}`;
  const common=`${attrs} ${attributes.childfield ? `name="${name}"` : ''} data-action="form-value" aria-label="${name}" class="${cls}" ${required ? 'required aria-required="true"' : ''}`;
  if(field==='Payment Type' && isPaymentModel(ctx.model))return `<div role="radiogroup" aria-label="Payment Type">${['Send','Receive'].map(option=>`<label><input type="radio" ${common} name="payment-type" value="${option}" ${raw.toLowerCase()===option.toLowerCase() ? 'checked' : ''}> ${option}</label>`).join('')}</div>`;
  if (type==='checkbox') return `<input type="checkbox" ${common} ${value===true || value==='true' ? 'checked' : ''}>`;
  if ((longFields.has(field) || ctx.def.fieldTypes?.[field]==='text-area') && !attributes.table) return `<textarea ${common} rows="${ctx.model==='bookings' && field==='Address' ? 1 : ['Description','Content'].includes(field) ? 4 : 2}">${esc(raw)}</textarea>`;
  let formatted=raw;
  if (type==='datetime-local') formatted=raw.replace(' ','T').slice(0,16);
  if (type==='date') formatted=raw.slice(0,10);
  return `<input type="${type}" ${common} value="${esc(formatted)}" ${options.length ? `list="${list}"` : ''} ${type==='number' ? `${field==='Temperature'||declaredType==='signed-money' ? '' : 'min="0"'} step="any"` : ''} ${field==='Taxes' ? 'placeholder="0" title="Local tax percentage"' : ''}>`;
}
function field(ctx,name,value) {
  let content;
  if (ctx.edit && (!computedFields.has(name) || name==='TEU') && !ctx.def.computed?.includes(name)) content=input(ctx,name,value,{field:name});
  else {
    const model=relations[name], refId=name==='Pre Booking' ? valuesOf(ctx)['Pre Booking ID'] : undefined;
    content=`<div class="field-value">${refId ? `<a href="#" data-action="form-related" data-model="${model}" data-id="${esc(refId)}">${esc(scalar(value))}</a>` : relationDisplay(ctx,name,value)}</div>`;
  }
  return `<div class="field"><label>${esc(name)}</label>${content}</div>`;
}
function interleave(fields) {
  const half=Math.ceil(fields.length/2), ordered=[];
  for(let i=0;i<half;i++){ordered.push(fields[i]);if(fields[i+half])ordered.push(fields[i+half]);}
  return ordered;
}
function section(ctx,definition) {
  const v=valuesOf(ctx), names=interleave(definition.fields || []);
  return `<section><h2 class="section-title">${esc(definition.title)}</h2><div class="field-grid">${names.map(name=>field(ctx,name,v[name])).join('')}</div></section>`;
}

function totalsFor(values) {
  const lines=values.lines || {}, number=v=>Number.isFinite(Number(v)) ? Number(v) : 0, minor=v=>Math.round(number(v)*100);
  let cost=0,revenue=0,net=0,tax=0,repair=0;
  for (const row of lines.Charges || []) {cost+=Math.round(number(row['No of Units'])*minor(row['Cost Rate per Unit']));revenue+=Math.round(number(row['No of Units'])*minor(row['Sell Rate per Unit']));}
  for (const row of lines['Invoice Lines'] || []) {
    if (row.Type==='Section' || row.Type==='Note') continue;
    const base=Math.round(number(row.Quantity)*minor(row.Price));net+=base;tax+=Math.round(base*number(row['Tax %'] ?? row.Taxes)/100);
  }
  for (const row of lines['Repair Job'] || []) repair+=Math.round(number(row.Quantity)*minor(row['Unit Price']));
  return {'Estimated Total Cost':cost/100,'Estimated Total Revenue':revenue/100,'Estimated Profit':(revenue-cost)/100,'Estimated Margin Percent':revenue ? Math.round((revenue-cost)/revenue*10000)/100 : 0,'Tax Excluded':net/100,Tax:tax/100,Total:(net+tax)/100,'Total Cost':repair/100,Amount:number(values.Amount)};
}
function totalValue(key,value,currency='PKR') {return key==='Estimated Margin Percent' ? `${money(value)} %` : `${money(value)} ${currency==='PKR' ? 'Rs.' : currency}`;}
function totals(ctx) {
  if(ctx.def.pricingDefinition)return '';
  const v=valuesOf(ctx), calculated=ctx.edit ? totalsFor(v) : v;
  const keys=isDocumentModel(ctx.model) ? ['Tax Excluded','Tax','Total'] : isPaymentModel(ctx.model) ? ['Amount'] : ctx.model==='repairs' ? ['Total Cost'] : ctx.def.tables?.some(t=>t.title==='Charges') ? ['Estimated Total Cost','Estimated Total Revenue','Estimated Profit','Estimated Margin Percent'] : [];
  if (!keys.length) return '';
  return `<section class="totals"><div class="total-grid">${keys.map(key=>`<span>${esc(key)}</span><strong data-total="${esc(key)}">${esc(totalValue(key,calculated[key],currencyOf(v) || 'PKR'))}</strong>`).join('')}</div></section>`;
}
function lineValue(row,column) {return column==='Taxes' ? row.Taxes ?? row['Tax %'] : row[column];}
function calculatedLine(title,row,column) {
  if (column==='TEU') return Number(row.Count || 0)*(/^20/.test(row['Container Type']) ? 1 : /^4[05]/.test(row['Container Type']) ? 2 : 0);
  if (column==='Subtotal') return Math.round(Number(row.Quantity || 0)*Math.round(Number(row[title==='Repair Job' ? 'Unit Price' : 'Price'] || 0)*100))/100;
  return row[column] || 0;
}
const isComputedLine=(title,column)=>computedFields.has(column) && (column!=='TEU' || title==='Container Summary');
function lineTable(ctx,definition,{heading=true,readOnly=false}={}) {
  if(ctx.model==='charges_tariff' && definition.title==='Charges')return renderTariffTable(ctx,definition,heading);
  if (definition.dialogFields) return childTable(ctx,definition,heading);
  const title=definition.title, columns=definition.columns || [], rows=rowsOf(ctx,title), editable=ctx.edit && !readOnly && !definition.readOnly && !(isFinancialModel(ctx.model) && title==='Journal Items');
  const controls=title==='Container Details' ? `<div class="line-tools"><button type="button" data-action="line-template" data-table="${esc(title)}" aria-label="Download container template">${icon('f019')}</button><button type="button" data-action="container-import" ${!editable ? 'disabled' : ''}>Upload Containers</button><button type="button" data-action="commodity-update" ${!editable ? 'disabled' : ''}>Update Commodity</button></div>` : title==='Charges' ? `<div class="line-tools"><button type="button" data-action="tariff-buy" ${!editable || ctx.model!=='bookings' ? 'disabled' : ''}>Fetch Buy Tariff</button><button type="button" data-action="tariff-sell" ${!editable || ctx.model!=='bookings' ? 'disabled' : ''}>Fetch Sell Tariff</button><button type="button" data-action="line-clear" data-table="Charges" ${!editable ? 'disabled' : ''}>Detach All Charges</button></div>` : '';
  return `<section data-line-section="${esc(title)}">${heading ? `<h2 class="section-title">${esc(title)}</h2>` : ''}${controls}<div class="lines-wrap"><table class="lines" aria-label="${esc(title)}"><thead><tr>${columns.map(c=>`<th scope="col">${esc(c)}</th>`).join('')}${editable ? '<th scope="col"><span class="muted">Actions</span></th>' : ''}</tr></thead><tbody>${rows.map((row,index)=>{
    if (row.Type==='Section' || row.Type==='Note') return `<tr><td colspan="${columns.length}">${editable ? input(ctx,'Label',row.Label,{table:title,row:index,column:'Label'}) : `<${row.Type==='Section' ? 'strong' : 'em'}>${esc(row.Label)}</${row.Type==='Section' ? 'strong' : 'em'}>`}</td>${editable ? removeLine(title,index) : ''}</tr>`;
    return `<tr>${columns.map(column=>`<td>${editable && !definition.computed?.includes(column) && !isComputedLine(title,column) ? input(ctx,column,lineValue(row,column),{table:title,row:index,column}) : isComputedLine(title,column) ? `<span data-line-total="${esc(column)}" data-table="${esc(title)}" data-row="${index}">${esc(column==='TEU' ? calculatedLine(title,row,column) : money(calculatedLine(title,row,column)))}</span>` : relationDisplay(ctx,column,lineValue(row,column))}</td>`).join('')}${editable ? removeLine(title,index) : ''}</tr>`;
  }).join('')}${editable ? `<tr><td colspan="${columns.length+1}"><button type="button" class="add-line" data-action="line-add" data-table="${esc(title)}">Add a line</button>${title==='Invoice Lines' ? `<button type="button" class="add-line" data-action="line-section" data-table="${esc(title)}">Add a section</button><button type="button" class="add-line" data-action="line-note" data-table="${esc(title)}">Add a note</button>` : ''}</td></tr>` : ''}${!rows.length ? `<tr><td colspan="${columns.length+1}" class="muted">${editable ? '' : 'No records available!'}</td></tr>` : ''}</tbody></table></div></section>`;
}
function childTable(ctx,definition,heading) {
  const title=definition.title, rows=rowsOf(ctx,title), columns=definition.columns || [];
  return `<section data-line-section="${esc(title)}">${heading ? `<h2 class="section-title">${esc(title)}</h2>` : ''}${ctx.edit ? `<div class="line-tools"><button type="button" data-action="child-add" data-table="${esc(title)}">Add</button></div>` : ''}<div class="lines-wrap"><table class="lines" aria-label="${esc(title)}"><thead><tr>${columns.map(name=>`<th scope="col">${esc(name)}</th>`).join('')}${ctx.edit ? '<th scope="col">Actions</th>' : ''}</tr></thead><tbody>${rows.map((row,index)=>`<tr>${columns.map((name,column)=>`<td>${column===0 ? `<button type="button" class="link" data-action="child-edit" data-table="${esc(title)}" data-row="${index}" aria-label="Open ${esc(title)} row ${index+1}">${esc(scalar(row[name]) || `Line ${index+1}`)}</button>` : esc(scalar(row[name]))}</td>`).join('')}${ctx.edit ? removeLine(title,index) : ''}</tr>`).join('')}${!rows.length ? `<tr><td colspan="${columns.length+1}" class="muted">No records available!</td></tr>` : ''}</tbody></table></div></section>`;
}
function openChildDialog(ctx,title,index=null) {
  const definition=ctx.def.tables?.find(table=>table.title===title);
  if(!definition?.dialogFields)throw Error('This line form is not available.');
  if(!ctx.edit && index===null)throw Error('Choose Edit before adding lines.');
  const existing=rowsOf(ctx,title)[index], editing=ctx.edit && !ctx.record?.archived;
  if(index!==null && !existing)throw Error('This line is no longer available.');
  const values=structuredClone(existing || definition.defaults || {});
  const html=`<div class="field-grid">${interleave(definition.dialogFields).map(name=>`<div class="field"><label>${esc(name)}</label>${editing ? input(ctx,name,values[name],{childfield:name}) : `<div class="field-value">${relationDisplay(ctx,name,values[name])}</div>`}</div>`).join('')}</div>${datalists(ctx)}`;
  const commit=form=>{
    if(!ctx.edit || ctx.record?.archived)throw Error('This job is read-only.');
    const row={...values};
    for(const element of form.querySelectorAll('[data-childfield]'))row[element.dataset.childfield]=element.type==='checkbox' ? element.checked : element.value;
    if(!definition.dialogFields.some(name=>row[name]===true || typeof row[name]!=='boolean' && String(row[name] ?? '').trim()))throw Error('Enter at least one line detail.');
    for(const name of definition.required || [])if(!String(row[name] ?? '').trim())throw Error(`${name} is required.`);
    ctx.draft.lines ||= {};const rows=ctx.draft.lines[title] ||= [];
    if(index===null){if(rows.length>=1000)throw Error('At most 1000 lines are allowed.');rows.push(row);}else rows[index]=row;
    ctx.render();
  };
  ctx.modal(`${index===null ? 'Create' : 'Open'} ${title}`,html,editing ? async form=>commit(form) : null,'Save & Close');
  if(!editing || typeof document==='undefined')return;
  const dialog=document.querySelector('dialog'), form=dialog?.querySelector?.('form'), footer=dialog?.querySelector?.('footer');
  if(!form || !footer || typeof document.createElement!=='function')return;
  const discard=footer.querySelector('[data-close]');if(discard)discard.textContent='Discard';
  const saveNew=document.createElement('button');saveNew.type='button';saveNew.textContent='Save & New';
  saveNew.onclick=async()=>{
    if(!form.reportValidity())return;
    saveNew.disabled=true;
    try{commit(form);openChildDialog(ctx,title);}
    catch(error){const area=form.querySelector('[role=alert]');if(area){area.textContent=error.message;area.hidden=false;}else ctx.notify(error.message);}
    finally{saveNew.disabled=false;}
  };
  footer.insertBefore(saveNew,discard || null);
}
function removeLine(title,index) {return `<td class="actions"><button type="button" class="remove" aria-label="Delete row ${index+1}" data-action="line-remove" data-table="${esc(title)}" data-row="${index}">${icon('f014')}</button></td>`;}
function datalists(ctx) {
  const names=new Set((ctx.def.sections || []).flatMap(s=>s.fields || []).concat((ctx.def.tables || []).flatMap(t=>[...(t.columns || []),...(t.dialogFields || [])]),Object.values(ctx.def.tabContent || {}).flatMap(t=>t.fields || [])));
  return [...names].map(name=>{const options=choices(ctx,name);return options.length ? `<datalist id="choices-${encodeURIComponent(name).replace(/%/g,'-')}">${options.map(v=>`<option value="${esc(v)}"></option>`).join('')}</datalist>` : '';}).join('');
}

function tabs(ctx) {
  const names=ctx.def.tabs || [];if (!names.length) return '';
  const active=names.includes(ctx.tab) ? ctx.tab : names[0], table=(ctx.def.tables || []).find(t=>t.title===active);
  let body='';
  const content=ctx.def.tabContent?.[active];
  if(active==='Jobs' && ctx.model==='manifest')body=renderManifestJobs(ctx);
  else if (content) {
    body=content.fields?.length ? `<div class="field-grid">${interleave(content.fields).map(name=>field(ctx,name,valuesOf(ctx)[name])).join('')}</div>` : '';
    for(const name of content.tables || []) {const definition=ctx.def.tables.find(t=>t.title===name);if(definition)body+=lineTable(ctx,definition,{heading:name!==active});}
    if(content.conditionalUnverified && valuesOf(ctx)['Is Insured'])body+='<p class="muted">The conditional insurance details have not been captured yet.</p>';
    if(ctx.model==='edi_template'&&active==='Template Maps')body='<div class="line-tools"><button type="button" data-action="form-edi-tree">Open Tree</button></div>'+body;
  }
  else if (table) body=lineTable(ctx,table,{heading:false});
  else if (active==='Journal Items' && isFinancialModel(ctx.model)) body=lineTable(ctx,{title:'Journal Items',columns:['Account','Debit','Credit','Currency']},{heading:false,readOnly:true});
  else if (['Terms & Conditions','Remarks','Internal Notes','T & C'].includes(active)) {
    body=ctx.edit ? input(ctx,active,valuesOf(ctx)[active],{field:active}) : `<div class="field-value">${esc(valuesOf(ctx)[active] || '')}</div>`;
    if(active==='Terms & Conditions'&&ctx.edit&&isDocumentModel(ctx.model)&&refRows(ctx,'invoice_terms_condition').length)body+='<button type="button" data-action="invoice-terms-template">Apply terms template</button>';
  }
  else if (active==='Addresses' && ['contacts','principals'].includes(ctx.model)) body=lineTable(ctx,{title:'Addresses',columns:['Name','Street','City','Country','Phone','Email']},{heading:false});
  else if (active==='Meeting Details' && ctx.model==='meetings') body='';
  else body='<p class="muted">This source tab has not been fully inspected. Its remaining fields and actions are not implemented.</p>';
  return `<div class="tabs" role="tablist">${names.map(name=>`<button type="button" role="tab" aria-selected="${name===active}" class="${name===active ? 'active' : ''}" data-action="form-tab" data-tab="${esc(name)}">${esc(name)}</button>`).join('')}</div><div class="tab-content" role="tabpanel">${body}</div>`;
}
function smartButtons(ctx) {
  const v=valuesOf(ctx), buttons=[];
  if (['export_jobs','import_jobs'].includes(ctx.model) && ctx.record && !ctx.edit) buttons.push('<button type="button" data-action="job-movements">Container Activities</button>');
  if (v['Service Job ID']) buttons.push(`<button type="button" data-action="form-related" data-model="export_jobs" data-id="${esc(v['Service Job ID'])}">${icon('f21a')} Service Job</button>`);
  if (v['Pre Booking ID']) buttons.push(`<button type="button" data-action="form-related" data-model="bookings" data-id="${esc(v['Pre Booking ID'])}">${icon('f0c5')} Pre Booking</button>`);
  if (isSeaJobList(ctx.model)) {
    for(const [side,spec] of Object.entries(jobChargeSides)) {
      const count=rowsOf(ctx,'Charges').filter(row=>hasJobCharge(row,side)).length;
      buttons.push(`<button type="button" data-action="job-charge-open" data-side="${side}" ${!ctx.record || ctx.edit?'disabled':''}>${icon('f0d6')}<strong>${count}</strong><br>${spec.title}s</button>`);
    }
  }
  if (ctx.model==='maintenance' && ctx.record && !ctx.edit) buttons.push(`<button type="button" data-action="maintenance-repair">${icon('f0ad')} Create Repair Request</button>`);
  if (ctx.model==='maintenance' && ctx.edit) buttons.push('<button type="button" data-action="maintenance-checklist">Load inspection checklist</button>');
  return buttons.length ? `<div class="smartbuttons">${buttons.join('')}</div>` : '';
}
function header(ctx) {
  const v=valuesOf(ctx), number=ctx.record?.number || (ctx.model==='bookings' ? 'New Pre Booking Number' : ctx.model==='schedules' ? 'New Schedule' : ctx.model==='invoices' ? 'Draft' : 'New');
  if (ctx.model==='bookings') return `<div class="sheet-head"><div><small>Pre Booking Number</small><h1>${esc(number)}</h1></div><div><small>Gate Pass No</small><h1>${esc(v['Gate Pass No'] || 'New')}</h1></div><div><small>CRO No</small><h1>${esc(v['CRO No'] || 'New')}</h1></div></div>`;
  if (['export_jobs','import_jobs','consolidations'].includes(ctx.model)) return `<div class="sheet-head"><div><small>Job ID</small><h1>${esc(number)}</h1></div>${(ctx.def.headerFields || ['MBL No','House BL No','CRO No']).map(name=>`<div><small>${esc(name)}</small>${ctx.edit ? input(ctx,name,v[name],{field:name}) : `<h1>${esc(v[name])}</h1>`}</div>`).join('')}</div>`;
  return `<div class="sheet-head"><div><small>${esc(financeSpecs[ctx.model]?.label || ctx.def.title)}</small><h1>${esc(v.Subjects || v.Name || v['Meeting Subject'] || number)}</h1></div></div>`;
}
function chatter(ctx) {
  const saved=!isNew(ctx), attachments=ctx.attachments?.attachments || ctx.attachments || [], activities=ctx.activity?.activity || ctx.activity || [];
  return `<section class="chatter" aria-label="Activity history">${renderRecordCommunication(ctx)}<div>${attachments.map(a=>`<a class="attachment" href="/api/attachments/${encodeURIComponent(a.id)}/download">${icon('f15b')} ${esc(a.name)} <span class="muted">${Math.ceil(a.size/1024)} KB</span></a>`).join('')}</div>${activities.map(a=>`<article class="activity"><span class="avatar">${esc((a.author || ctx.user?.name || 'U')[0])}</span><div><strong>${esc(a.author || ctx.user?.name)}</strong> <small>${esc(a.createdAt ? new Date(a.createdAt).toLocaleString() : '')} ${a.kind==='message'?'· Local message':a.kind==='note'?'· Note':''}</small><p>${esc(a.body)}</p></div></article>`).join('')}${!saved ? '<p class="muted">Creating a new record…</p>' : ''}</section>`;
}

export function renderForm(ctx) {
  if(ctx.model==='export_jobs' && ctx.edit && isNew(ctx)) {
    for(const [name,value] of Object.entries(ctx.def.defaults || {})) if(ctx.draft[name]===undefined)ctx.draft[name]=value;
    if(ctx.draft.Responsible===undefined)ctx.draft.Responsible=ctx.user?.name || '';
  }
  const definitions=ctx.def.sections || [], tables=ctx.def.tables || [], tabTables=new Set(ctx.def.tabs || []);
  let body='';
  if(ctx.model==='bookings') {
    for(const def of definitions) {
      body+=section(ctx,def);
      if(def.title==='General Information') body+=tables.filter(t=>!['Charges'].includes(t.title)).map(t=>lineTable(ctx,t)).join('');
    }
    body+=tables.filter(t=>t.title==='Charges').map(t=>lineTable(ctx,t)).join('');
  } else {
    body=definitions.map(def=>section(ctx,def)).join('');
    body+=tables.filter(t=>!tabTables.has(t.title) && !t.tab).map(t=>lineTable(ctx,t)).join('');
  }
  const states=ctx.def.states || [], state=ctx.record?.state || states[0];
  const actionable=!isNew(ctx) && !ctx.edit && !ctx.record.archived, allowed=ctx.def.transitions?.[state] || [];
  const draftBooking=ctx.model==='bookings' && ctx.edit && isNew(ctx);
  let actions=(actionable || draftBooking) && allowed.length ? '<button type="button" class="primary" data-action="status">Change Status</button>' : '';
  const direct=ctx.model==='charges_tariff' ? state==='Approved' ? ['UnApprove','Unapproved'] : ['Approve','Approved'] : isFinancialModel(ctx.model) && state==='Draft' ? ['Confirm','Posted'] : ctx.model==='journal_entries' && state==='Draft' ? ['Post','Posted'] : ctx.model==='maintenance' && state==='NEW REQUEST' ? ['Start','IN PROGRESS'] : ctx.model==='repairs' && state==='NEW REQUEST' ? ['Send For Approval','TO APPROVE'] : ctx.model==='bookings' && state==='CRO Generated' ? ['Send for Approval','To Approve'] : null;
  if(actionable && direct && allowed.includes(direct[1])) actions+=`<button type="button" data-action="status" data-state="${esc(direct[1])}">${esc(direct[0])}</button>`;
  if(actionable && ctx.model==='bookings' && state==='Approved' && !ctx.record.values?.['Service Job ID']) actions+='<button type="button" class="primary" data-action="convert">Create Job</button>';
  actions+=ledgerWorkflowActions(ctx);
  const status=states.length ? `<div class="statusbar">${actions}<div class="stages" aria-label="Record status">${states.map(name=>`<span class="stage ${name===state ? 'current' : ''}" ${name===state ? 'aria-current="step"' : ''}>${esc(name)}</span>`).join('')}</div></div>` : '';
  const footer=ctx.model==='bookings' ? totals(ctx)+tabs(ctx) : tabs(ctx)+totals(ctx);
  const financialNotice=isPaymentModel(ctx.model) ? '<p class="notice">Local ledger only. Confirm records an entry; it does not transfer money or reconcile documents. Only Manual payments through a configured local cash or bank journal are supported.</p>' : '';
  return `${status}<div class="form-background" data-record-form data-model="${esc(ctx.model)}"><div class="sheet">${smartButtons(ctx)}${header(ctx)}${financialNotice}${ledgerWorkflowDetail(ctx)}${body}${footer}${datalists(ctx)}</div>${chatter(ctx)}</div>`;
}

export function captureForm(ctx) {
  if(!ctx.edit || typeof document==='undefined') return ctx.draft;
  const root=document.querySelector('[data-record-form]');
  if(!root || root.dataset.model!==ctx.model) return ctx.draft;
  ctx.draft ||= {};
  for(const element of root.querySelectorAll('[data-field]')) {if(element.type==='radio' && !element.checked)continue;ctx.draft[element.dataset.field]=element.type==='checkbox' ? element.checked : element.value;}
  for(const element of root.querySelectorAll('input[data-table],select[data-table],textarea[data-table]')) {
    const {table,row,column}=element.dataset;
    ctx.draft.lines ||= {};ctx.draft.lines[table] ||= [];
    ctx.draft.lines[table][Number(row)] ||= {};
    const item=ctx.draft.lines[table][Number(row)];
    item[column]=element.type==='checkbox' ? element.checked : element.value;
    if(column==='Taxes' && /^\d*(\.\d+)?%?$/.test(item[column])) item['Tax %']=Number(item[column].replace('%','') || 0);
  }
  return ctx.draft;
}

function dialogValue(form,name) {
  if(form && typeof form.get==='function') return form.get(name);
  if(form?.elements?.namedItem) return form.elements.namedItem(name)?.value;
  return document.querySelector(`dialog [name="${name}"]`)?.value || '';
}
function download(name,text,type='text/csv;charset=utf-8') {
  const url=URL.createObjectURL(new Blob([text],{type})), link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function refreshPreview(ctx) {
  const totals=totalsFor(ctx.draft);
  for(const element of document.querySelectorAll('[data-total]')) element.textContent=totalValue(element.dataset.total,totals[element.dataset.total],currencyOf(ctx.draft) || 'PKR');
  for(const element of document.querySelectorAll('[data-line-total]')) {const row=ctx.draft.lines?.[element.dataset.table]?.[Number(element.dataset.row)];if(row)element.textContent=element.dataset.lineTotal==='TEU' ? String(calculatedLine(element.dataset.table,row,'TEU')) : money(calculatedLine(element.dataset.table,row,element.dataset.lineTotal));}
}
async function refreshKeepingDraft(ctx) {
  const editing=ctx.edit, draft=editing ? structuredClone(ctx.draft) : null;
  await ctx.refresh();
  if(editing){ctx.edit=true;ctx.draft=draft;ctx.render();}
}

export async function formAction(action,element,ctx) {
  if(action.startsWith('comm-')){captureForm(ctx);return communicationAction(action,element,ctx);}
  if(action.startsWith('tariff-')){captureForm(ctx);return tariffAction(action,element,ctx);}
  if(action.startsWith('manifest-')){captureForm(ctx);if(ctx.edit && action==='manifest-open-job')throw Error('Save or discard your changes before opening a related job.');return manifestAction(action,element,ctx);}
  if(action==='form-edi-tree'&&ctx.model==='edi_template'){
    captureForm(ctx);
    ctx.modal('Open XML tree','<label for="tree-sample">EDI File</label><input type="file" id="tree-sample" name="sample" accept=".xml,application/xml,text/xml" required>',async form=>{
      const sample=form.elements.sample.files[0];
      if(!sample||sample.size>1024*1024)throw Error('Choose a UTF-8 XML file up to 1 MB.');
      const tree=await ctx.api('/api/edi/tree','POST',{xml:await sample.text()});
      const namespaces=tree.namespaces.length?`<p>${tree.namespaces.map(row=>`${esc(row.prefix)} · ${esc(row.uri)}`).join('<br>')}</p>`:'';
      const lines=tree.paths.map(row=>`<tr><td><code>${esc(row.path)}</code></td><td>${row.count}</td></tr>`).join('');
      ctx.modal('XML tree',`${namespaces}<p>Showing ${tree.paths.length} of ${tree.total} unique paths.</p><div class="lines-wrap"><table class="record-table"><thead><tr><th scope="col">Path</th><th scope="col">Occurrences</th></tr></thead><tbody>${lines}</tbody></table></div>`);
    },'Open Tree');
    return true;
  }
  if(action==='invoice-terms-template'&&ctx.edit&&isDocumentModel(ctx.model)) {
    captureForm(ctx);
    const options=refRows(ctx,'invoice_terms_condition');
    ctx.modal('Apply terms template',`<label for="terms-template">Template</label><select id="terms-template" name="template" required>${options.map(row=>`<option value="${row.id}">${esc(row.values.Name)}</option>`).join('')}</select>`,async form=>{
      const entry=options.find(row=>row.id===Number(dialogValue(form,'template')));
      if(!entry)throw Error('Select an invoice terms template.');
      ctx.draft['Terms & Conditions']=String(entry.values.Content || '');
      ctx.render();
    },'Apply');
    return true;
  }
  if(!['form-tab','child-add','child-edit','line-add','line-remove','line-section','line-note','line-clear','form-value','form-note','form-attachments','attachment-upload','form-related','form-scroll','line-template','container-import','container-upload','commodity-update'].includes(action)) return false;
  captureForm(ctx);
  if(action==='child-add' || action==='child-edit'){openChildDialog(ctx,element.dataset.table,action==='child-edit' ? Number(element.dataset.row) : null);return true;}
  if(action==='form-value') {if(ctx.edit)refreshPreview(ctx);return true;}
  if(action==='form-tab') {ctx.tab=element.dataset.tab;ctx.render();return true;}
  if(action==='form-related') {if(ctx.edit)throw Error('Save or discard your changes before opening a related record.');await ctx.navigate(element.dataset.model,element.dataset.id ? Number(element.dataset.id) : undefined);return true;}
  if(action==='form-scroll') {const target=[...document.querySelectorAll('[data-line-section]')].find(el=>el.dataset.lineSection===element.dataset.target);target?.scrollIntoView({behavior:'smooth',block:'start'});return true;}
  if(action==='line-template') {const table=ctx.def.tables.find(t=>t.title===element.dataset.table);if(table)download('container-template.csv',table.columns.map(c=>'"'+c.replaceAll('"','""')+'"').join(',')+'\r\n');return true;}
  if(action==='form-note') {
    ctx.modal('Log note','<label for="note-body">Note</label><textarea id="note-body" name="body" required rows="5"></textarea>',async form=>{const body=String(dialogValue(form,'body') || '').trim();if(!body)throw Error('Write a note first.');await ctx.api(`/api/records/${ctx.model}/${ctx.record.id}/note`,'POST',{body});await refreshKeepingDraft(ctx);},'Log note');return true;
  }
  if(action==='form-attachments') {
    ctx.modal('Attachments','<p>Attach a PDF, image, text, CSV, XLSX or DOCX file up to 5 MB.</p><input type="file" aria-label="Select attachment" accept=".pdf,.png,.jpg,.jpeg,.txt,.csv,.xlsx,.docx" data-action="attachment-upload"><p class="muted">Files stay in this local app.</p>',async()=>{},'Close');return true;
  }
  if(action==='attachment-upload') {
    const file=element.files?.[0];if(!file)return true;
    if(file.size>5*1024*1024)throw Error('Attachments must be at most 5 MB.');
    const type=attachmentTypes[file.name.split('.').pop().toLowerCase()];if(!type)throw Error('This file type is not supported.');
    const bytes=new Uint8Array(await file.arrayBuffer());let binary='';for(let offset=0;offset<bytes.length;offset+=16384)binary+=String.fromCharCode(...bytes.subarray(offset,offset+16384));
    await ctx.api(`/api/records/${ctx.model}/${ctx.record.id}/attachments`,'POST',{name:file.name,type,data:btoa(binary)});ctx.notify('Attachment saved.');await refreshKeepingDraft(ctx);return true;
  }
  if(!ctx.edit)throw Error('Choose Edit before changing lines.');
  if(action.startsWith('line-')) {
    const title=element.dataset.table;ctx.draft.lines ||= {};const rows=ctx.draft.lines[title] ||= [];
    if(action==='line-remove') rows.splice(Number(element.dataset.row),1);
    else if(action==='line-clear') rows.splice(0);
    else rows.push(action==='line-section' || action==='line-note' ? {Type:action==='line-section' ? 'Section' : 'Note',Label:''} : title==='Charges' ? {'No of Units':1,'Cost Rate per Unit':0,'Sell Rate per Unit':0} : title==='Invoice Lines' ? {Quantity:1,Price:0,'Tax %':0} : title==='Repair Job' ? {Quantity:1,'Unit Price':0,Currency:ctx.draft.Currency || 'PKR'} : {});
    ctx.render();return true;
  }
  if(action==='container-import') {ctx.modal('Upload Containers','<p>Choose a CSV with the column names from the template.</p><input type="file" accept=".csv,text/csv" aria-label="Container CSV" data-action="container-upload">',async()=>{},'Close');return true;}
  if(action==='container-upload') {
    const file=element.files?.[0];if(!file)return true;if(file.size>2*1024*1024)throw Error('Container CSV must be at most 2 MB.');
    const rows=parseCsv(await file.text());if(rows.length>1000)throw Error('Import at most 1000 containers at a time.');
    if(rows.some(row=>!row['Container Number']?.trim()))throw Error('Every row needs a Container Number.');
    ctx.draft.lines ||= {};ctx.draft.lines['Container Details'] ||= [];ctx.draft.lines['Container Details'].push(...rows);ctx.render();ctx.notify(`${rows.length} container lines added. Save the booking to keep them.`);return true;
  }
  if(action==='commodity-update') {ctx.modal('Update Commodity','<label for="commodity-value">Commodity</label><input id="commodity-value" name="commodity" required>',async form=>{const value=String(dialogValue(form,'commodity') || '').trim();if(!value)throw Error('Enter a commodity.');for(const row of ctx.draft.lines?.['Container Details'] || [])row.Commodity=value;ctx.render();ctx.notify('Commodity updated on the draft container lines.');},'Update');return true;}
  return false;
}
