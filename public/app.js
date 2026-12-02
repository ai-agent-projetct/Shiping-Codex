import { escape as h, parseCsv } from './logic.mjs';
import { renderForm, captureForm, formAction } from './forms.mjs';
import { renderCollection, collectionAction } from './views.mjs';
import { ledgerWorkflowAction } from './accounting-workflows.mjs';
import { isBankStatementScreen, loadBankStatementScreen, renderBankStatementScreen } from './bank-statements.mjs';
import { isDocumentImport,loadDocumentImport,renderDocumentImport,documentImportAction } from './edi-import.mjs';
import { isReportModel, loadFinancialReport } from './reports.mjs';
import { drawInvoiceCharts } from './invoice-charts.mjs';
import { activationPage, administrationUIAction, loadAdministration, renderAdministration } from './administration.mjs';
import { integrationUIAction, isIntegration, renderIntegration } from './integrations.mjs';
import { isFinancialModel } from './finance.mjs';
import { isOperationReportModel, loadOperationReport, renderRepairJobToolbar } from './operation-reports.mjs';
import { loadDiscuss, loadRecordCommunication, loadCommunicationSummary, communicationAction } from './communication.mjs';
import { documentChoices, renderShippingDocument } from './shipping-documents.mjs';
import { renderChargeAssignment, chargeAssignmentAction } from './charge-assignment.mjs';
import { bindCustomFilter, collectionFields, describeListFilters, normalizeListFilters, renderCustomFilter } from './list-filters.mjs';
import { isSeaJobList, optionalJobColumns } from './job-lists.mjs';
import { jobChargeAction, jobChargeApiPath, jobChargeControls, renderJobCharges } from './job-charges.mjs';
import { jobChargeSides } from './job-charge-spec.mjs';

const root = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const ctx = { api, navigate, refresh, render, notify, modal, reloadCatalog:start, page: 1, records: [], refs: {}, calendarDate: new Date() };
let generation = 0;
let toastTimer;
let busy = false;
let dirty = false;
let currentHash = '';

async function api(path, method = 'GET', body) {
  const response = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': ctx.csrf || '' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && ctx.user) {
      generation++;
      ctx.user = null;
      login();
    }
    throw Error(result.error || response.statusText);
  }
  return result;
}
function notify(message) {
  const toast = document.querySelector('#toast');
  toast.textContent = message;
  toast.className = 'show';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.className = '', 5500);
}
function modal(title, html, onSubmit, submitLabel = 'Save') {
  if (dialog.open) dialog.close();
  dialog.setAttribute('aria-labelledby','app-dialog-title');
  dialog.innerHTML = `<form><header><h2 id="app-dialog-title">${h(title)}</h2><button type="button" data-close aria-label="Close">×</button></header>
    <div class="dialog-body">${html}<div class="error" hidden role="alert"></div></div>
    <footer>${onSubmit ? `<button class="primary" type="submit">${h(submitLabel)}</button>` : ''}<button type="button" data-close>${onSubmit ? 'Cancel' : 'Close'}</button></footer></form>`;
  dialog.querySelectorAll('[data-close]').forEach(button => button.onclick = () => dialog.close());
  dialog.querySelector('form').onsubmit = async event => {
    event.preventDefault();
    if (!onSubmit) return;
    const form = event.currentTarget;
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    try { await onSubmit(form); if (dialog.contains(form)) dialog.close(); }
    catch (error) {
      const area = form.querySelector('[role=alert]');
      area.textContent = error.message;
      area.hidden = false;
    } finally { submit.disabled = false; }
  };
  dialog.showModal();
}
function login() {
  root.innerHTML = `<main class="login-layout"><section class="login-intro"><div class="brand-mark" aria-hidden="true">▰</div><h1>Cargo ERP</h1><p>Shipping agency workspace</p></section><section class="login"><h2>Sign in</h2><form id="signin">
    <label for="email">Email</label><input id="email" name="email" type="email" required autocomplete="username" value="admin@cargo.local">
    <label for="password">Password</label><input id="password" name="password" type="password" required autocomplete="current-password">
    <div role="alert" class="error" hidden></div><button class="primary">Log in</button></form>
    <small>Local sign-in details are in data/local-access.txt.</small></section></main>`;
  document.querySelector('#signin').onsubmit = async event => {
    event.preventDefault();
    const form = event.currentTarget;
    form.querySelector('button').disabled = true;
    try { Object.assign(ctx, await api('/api/login', 'POST', Object.fromEntries(new FormData(form)))); await start(); }
    catch (error) { const box = form.querySelector('[role=alert]'); box.textContent = error.message; box.hidden = false; }
    finally { form.querySelector('button').disabled = false; }
  };
}
const icon = code => `<span class="fa" aria-hidden="true">&#x${code};</span>`;
function button(action, label, attrs = '') {
  return `<button type="button" data-action="${action}" ${attrs}>${label}</button>`;
}
function dropdown(label, items, css = '', accessibleLabel = '') {
  const aria=accessibleLabel?` aria-label="${h(accessibleLabel)}"`:'';
  return `<div class="dropdown">${button('dropdown', label, `class="${css}" aria-expanded="false"${aria}`)}<div class="dropdown-menu">${items}</div></div>`;
}
const pathFor = (module, model, id) => '#/' + [module, model, id].filter(Boolean).map(encodeURIComponent).join('/');
const link = (module, model, text, css = '') => `<a href="${pathFor(module,model)}" class="${css}">${text}</a>`;
function owner(model) {
  const modules = ctx.catalog.modules;
  const has = module => module.defaultModel === model || module.menus.some(m => m.model === model || m.items?.some(i => i.model === model));
  return (ctx.module && has(ctx.module) ? ctx.module : modules.find(m => m.defaultModel === model) || modules.find(has))?.id || 'booking';
}
function navigate(model, id) {
  const hash = pathFor(owner(model), model, id);
  if (location.hash === hash) return loadRoute();
  location.hash = hash;
}
async function start() {
  ctx.catalog = await api('/api/catalog');
  await loadRoute();
}
function readRoute() {
  const [moduleId, modelId, id, section, side] = location.hash.replace(/^#\/?/, '').split('/');
  const module = ctx.catalog.modules.find(m => m.id === moduleId) || ctx.catalog.modules[0];
  const model = Object.hasOwn(ctx.catalog.models, modelId) ? modelId : module.defaultModel;
  const chargeSide=section==='charges' && /^[1-9]\d*$/.test(id) && isSeaJobList(model) && Object.hasOwn(jobChargeSides,side) ? side : null;
  return { module, model, id: /^(new|[1-9]\d*)$/.test(id) ? id : null, chargeSide };
}
function localDate(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0,10);
}
function initialDraft() {
  const values = structuredClone(ctx.def.defaults || {});
  const date = new Date();
  const today = localDate(date);
  if (ctx.model === 'bookings') {
    date.setDate(date.getDate()+30);
    Object.assign(values,{Date:today,'Booking Expiry Date':localDate(date)});
  }
  if (['export_jobs','import_jobs','consolidations'].includes(ctx.model)) Object.assign(values,{'Job Date':today,Responsible:ctx.user.name});
  if (['invoices','credit_notes','receipts'].includes(ctx.model)) values['Invoice Date'] = today;
  if (['bills','refunds','vendor_receipts'].includes(ctx.model)) Object.assign(values,{'Bill Date':today,'Accounting Date':today});
  if (['payments','vendor_payments'].includes(ctx.model)) values.Date=today;
  if (ctx.model==='journal_entries') values['Accounting Date']=today;
  if (ctx.model==='security_deposit') values['Deposit Date']=today;
  if (ctx.model==='principal_soa_summary') values.Date=today;
  if (ctx.model==='container_movements') {
    values['Activity Date']=today;
    values['Service Job']=ctx.query || '';
  }
  if (ctx.model === 'maintenance') Object.assign(values,{'Request Date':today,'Requested By':ctx.user.name});
  if (ctx.model==='repairs') {
    Object.assign(values,{Responsible:ctx.user.name,'Scheduled Date':today},ctx.pendingRepair || {});
    ctx.pendingRepair=null;
  }
  if (ctx.model === 'meetings') {
    const date = localDate(new Date(ctx.calendarDate || Date.now()));
    Object.assign(values,{'Starting at':date+'T09:00','Ending At':date+'T10:00',Organizer:ctx.user.name});
  }
  return values;
}
function isForm() { return Boolean(ctx.record || ctx.edit); }
function recordsPath() { return '/api/records/' + ctx.model; }
function currentPath() { return recordsPath() + '/' + ctx.record.id; }
function searchParams() {
  const params=new URLSearchParams({q:ctx.query,state:ctx.stateFilter,archived:ctx.archived?'1':'0',sort:ctx.sortField || '',direction:ctx.sortDirection || '',preset:ctx.preset || ''});
  if (ctx.conditions.length) params.set('conditions',JSON.stringify(ctx.conditions));
  if (ctx.legacyFilter) {
    params.set('field',ctx.legacyFilter.field);
    params.set('contains',ctx.legacyFilter.contains);
  }
  return params;
}
const columnPreferenceKey=()=>`job-columns:${ctx.user.id}:${ctx.model}`;
function savedJobColumns() {
  try {
    const saved=JSON.parse(localStorage.getItem(columnPreferenceKey()));
    return Array.isArray(saved) ? optionalJobColumns.filter(field=>saved.includes(field)) : [];
  } catch {
    return [];
  }
}

async function loadJobGroup(value,page) {
  const ticket=generation;
  const query=searchParams();
  query.set('groupBy',ctx.group);
  query.set('groupValue',value);
  query.set('page',page);
  const rows=await api(recordsPath()+'?'+query);
  if (ticket===generation) {
    ctx.jobGroupPages.set(value,rows);
    render();
  }
}

const referenceData=()=>api('/api/references');
async function loadRoute() {
  if (!ctx.user || !ctx.catalog) return;
  const ticket = ++generation;
  const priorHash=currentHash;
  currentHash=location.hash;
  dirty=false;
  const {module,model,id,chargeSide} = readRoute();
  if(model==='edi' && priorHash!==currentHash) ctx.ediReturnHash=priorHash.startsWith('#/operations/') ? priorHash : '';
  if (ctx.model !== model) Object.assign(ctx, {
    page:1, query:'', stateFilter:'', archived:false, group:'', sortField:'', sortDirection:'asc',preset:'',conditions:[],legacyFilter:null,
    selectedIds:[], collapsedGroups:[], inlineEdit:null, reportPage:1, operationPage:1, chargePreview:null,
    bankPreview:null,bankMatched:false,bankPage:1,bankMatch:null,bankImportResult:null,documentPreview:null,documentImportResult:null,adminQuery:'',view:ctx.catalog.models[model].view || 'list',calendarMode:'Week'
  });
  Object.assign(ctx,{module,model,def:ctx.catalog.models[model],record:null,edit:false,draft:{},tab:ctx.catalog.models[model].tabs?.[0] || '',activity:[],attachments:[],error:'',loading:true,chargeSide,jobChargeDraft:null,jobChargeSheet:null});
  if (isSeaJobList(model)) ctx.optionalColumns=savedJobColumns();
  if(model==='container_movements' && ctx.pendingJob) {ctx.query=ctx.pendingJob;ctx.pendingJob=null;}
  render();
  try {
    let result = {};
    const summary=loadCommunicationSummary(ctx).catch(()=>null);
    if (ctx.def.view==='administration') result.adminData=await loadAdministration(ctx);
    else if (model==='charge_assignment') result.chargeOptions=await api('/api/charge-assignment/options');
    else if(isBankStatementScreen(model)) result.bankScreen=await loadBankStatementScreen(ctx);
    else if(isDocumentImport(model)) result.documentImport=await loadDocumentImport(ctx);
    else if(!id && ctx.def.view==='create') result={edit:true,draft:initialDraft(),refs:await referenceData()};
    else if (chargeSide) {
      const [sheet,refs]=await Promise.all([api(jobChargeApiPath(model,id,chargeSide)),referenceData()]);
      result={jobChargeSheet:sheet,record:sheet.record,refs};
    } else if (id && ctx.def.coverage !== 'menu-only' && ctx.def.view!=='report' && !(id==='new' && (ctx.def.readOnly||ctx.def.workflowOnly))) {
      if (id === 'new') result = {edit:true,draft:initialDraft(),refs:await referenceData()};
      else {
        const url = recordsPath()+'/'+id;
        const [record,log,files,refs] = await Promise.all([api(url),api(url+'/activity'),api(url+'/attachments'),referenceData()]);
        result = {record,draft:structuredClone(record.values),activity:log.activity,attachments:files.attachments,refs};
        const [thread,manifest]=await Promise.all([
          loadRecordCommunication({...ctx,record}),
          model==='manifest'?api(url+'/jobs'):null
        ]);
        result.recordCommunication=thread;
        if (manifest) result.manifestData=manifest;
      }
    } else if (isOperationReportModel(model)) result.report=await loadOperationReport(ctx);
    else if (isReportModel(model)) result.report=await loadFinancialReport(ctx);
    else if (ctx.def.view === 'dashboard') result.report = await api('/api/reports');
    else if (ctx.def.view==='discuss') result.communication=await loadDiscuss(ctx);
    else if (ctx.def.coverage !== 'menu-only' && !['discuss','directory'].includes(ctx.def.view)) {
      const query=searchParams();
      query.set('page',ctx.page);query.set('limit',80);
      if (ctx.group && isSeaJobList(model)) query.set('groupBy',ctx.group);
      const list = await api(recordsPath()+'?'+query);
      result = {records:list.records,total:list.total,jobGroups:list.groups,jobGroupPages:new Map()};
      if (ctx.def.view === 'settings') {
        result.record = list.records[0] || null;
        result.edit = !result.record;
        result.draft = structuredClone(result.record?.values || ctx.def.defaults || {});
      }
    } else result = {records:[],total:0};
    result.communicationSummary=await summary;
    if (ticket === generation) Object.assign(ctx,result);
  } catch(error) { if (ticket === generation) ctx.error = error.message; }
  finally { if (ticket === generation && ctx.user) { ctx.loading = false; render(); } }
}
function refresh() { return loadRoute(); }

function sidebar() {
  const apps=ctx.catalog.modules.map(module=>link(module.id,module.defaultModel,
    `<img src="/assets/modules/${h(module.id)}.png" width="18" height="18" alt="">${h(module.label)}`,
    module.id===ctx.module.id?'active':''));
  return `<aside class="sidebar" id="application-sidebar"><div class="profile"><span class="avatar">${h(ctx.user.name[0])}</span><span class="profile-name">${h(ctx.user.name)}</span></div><nav aria-label="Applications">${apps.join('')}</nav></aside>`;
}
function topbar() {
  const selected=entry=>entry.model===ctx.model || entry.items?.some(selected);
  const menuEntry = entry => {
    const css=selected(entry)?'navbtn active':'navbtn';
    return entry.items ? dropdown(h(entry.label),entry.items.map(menuEntry).join(''),css)
      : link(ctx.module.id,entry.model,h(entry.label),css);
  };
  const summary=ctx.communicationSummary || {};
  const messages=`<a class="tool-link" aria-label="Inbox" href="${pathFor('discuss','discuss')}">${icon('f086')}${summary.unread?'<span class="notification">'+h(summary.unread)+'</span>':''}</a>`;
  const activities=button('comm-due',icon('f017')+(summary.dueActivities?'<span class="notification">'+h(summary.dueActivities)+'</span>':''),'class="tool-link" aria-label="Due activities"');
  return `<header class="topbar"><a class="module-title" href="${pathFor(ctx.module.id,ctx.module.defaultModel)}">${h(ctx.module.label)}</a><nav class="topnav" aria-label="Module menu">${ctx.module.menus.map(menuEntry).join('')}</nav><div class="tools">${messages}${activities}${dropdown(`<span class="avatar" aria-label="User menu">${h(ctx.user.name[0])}</span>`,button('logout','Log out'))}</div></header>`;
}
function actionValue(action, label, value, selected) {
  return button(action,(selected?'✓ ':'')+h(label),`data-value="${h(value)}"`);
}
function jobGroupMenu() {
  const options=collectionFields(ctx.def,ctx.model).map(field=>`<option>${h(field)}</option>`).join('');
  return actionValue('group','State','State',ctx.group==='State')+
    `<details class="custom-group"><summary>Add Custom Group</summary><form class="job-group-form"><label>Field<select name="field">${options}</select></label><button type="submit" class="primary">Apply</button></form></details>`;
}
function control() {
  const {def,record,edit} = ctx;
  const form = isForm();
  const browsable = !form && !ctx.chargeSide && !['discuss','dashboard','settings','report','wizard','directory','administration'].includes(def.view) && def.coverage !== 'menu-only';
  let actions = '';
  let searchActions = '';
  const home = pathFor(ctx.module.id,ctx.model);
  const posted = (isFinancialModel(ctx.model) || ctx.model==='journal_entries') && record?.state==='Posted';
  const locked = def.readOnlyStates?.includes(record?.state);
  const approvedTariff = ctx.model==='charges_tariff' && record?.state==='Approved';
  let title = h(def.title);
  if (ctx.chargeSide && record) {
    ({title,actions}=jobChargeControls(ctx,home,pathFor(ctx.module.id,ctx.model,record.id)));
  } else if (form) {
    title = `<a href="${home}">${title}</a> / ${h(record?.number || 'New')}`;
    if (edit) actions = button('save',def.view==='create'?'Create':'Save','class="primary"')+button('discard',def.view==='create'?'Cancel':'Discard');
    else {
      if (!record.archived && !posted && !approvedTariff && !def.readOnly && !locked) actions += button('edit','Edit','class="primary"');
      if (def.view !== 'settings' && !def.readOnly && !def.workflowOnly) actions += button('new','Create');
      actions += button('print','Print');
      const documents=documentChoices(record);
      if(documents.length)actions+=dropdown('Documents',documents.map(([key,label])=>actionValue('shipping-document',label,key)).join(''));
      if (record.archived) actions+=button('restore','Restore');
      if (!record.archived && !posted && def.view!=='settings' && !def.readOnly && !locked) actions += dropdown('Action',button('archive','Archive'));
    }
  } else if (browsable) {
    const exportParams=searchParams();
    if(ctx.selectedIds?.length)exportParams.set('ids',ctx.selectedIds.join(','));
    const exportLabel=ctx.selectedIds?.length ? (isSeaJobList(ctx.model)?'Export ':'')+ctx.selectedIds.length+' selected' : isSeaJobList(ctx.model)?'Export All':'';
    actions = (def.readOnly||def.workflowOnly?'':button('new','Create','class="primary"'))+`<a class="export-btn" href="${recordsPath()}/export?${h(exportParams)}" aria-label="${h(exportLabel || 'Export records')}" title="${h(exportLabel || 'Export records')}">${icon('f019')} ${h(exportLabel)}</a>`;
    const filters = [
      renderCustomFilter(def,ctx.conditions,ctx.model),
      actionValue('filter','All records','',!ctx.stateFilter && !ctx.archived && !ctx.preset && !ctx.conditions.length && !ctx.legacyFilter),
      ...(def.filters||[]).filter(f=>!def.states?.includes(f)).map(s=>actionValue('preset',s,s,s===ctx.preset)),
      ...(def.states||[]).map(s=>actionValue('filter',s,s,s===ctx.stateFilter)),
      button('archived',(ctx.archived?'✓ ':'')+'Archived')
    ];
    const groups = ['None',...(def.groupBy || [...(def.states?.length?['State']:[]),...(def.columns || []).slice(0,3)])];
    searchActions = dropdown(icon('f0b0')+' Filters',filters.join(''))+
      dropdown(icon('f03a')+' Group By',isSeaJobList(ctx.model)?jobGroupMenu():[...new Set(groups)].map(g=>actionValue('group',g,g==='None'?'':g,ctx.group===g)).join(''))+
      dropdown(icon('f005')+' Favorites',button('save-search','Save current search')+button('load-search','Load saved search')+(def.readOnly||def.workflowOnly?'':button('import','Import records')))+
      `<div class="pager"><span>${ctx.total ? ((ctx.page-1)*80+1)+'–'+Math.min(ctx.page*80,ctx.total) : '0'} / ${ctx.total || 0}</span>${button('previous',icon('f053'),`aria-label="Previous page" ${ctx.page<=1?'disabled':''}`)}${button('next',icon('f054'),`aria-label="Next page" ${ctx.page*80>=ctx.total?'disabled':''}`)}</div>`;
    if (['kanban','calendar'].includes(def.view)) searchActions += [def.view,'list'].map(v=>button('view',icon(v==='kanban'?'f009':v==='calendar'?'f073':'f03a'),`class="viewbtn ${ctx.view===v?'active':''}" title="${v}" aria-label="${v} view" data-value="${v}"`)).join('');
  }
  const filterLabel=ctx.stateFilter || ctx.preset;
  const customLabel=ctx.legacyFilter ? ctx.legacyFilter.field+' contains '+ctx.legacyFilter.contains : describeListFilters(def,ctx.conditions);
  const customChip=customLabel ? `<span class="search-chip custom-filter-chip" title="${h(customLabel)}"><span>${h(customLabel)}</span>${button('clear-custom-filter','×','aria-label="Remove custom filter"')}</span>` : '';
  const groupChip=ctx.group && isSeaJobList(ctx.model) ? `<span class="search-chip custom-filter-chip"><span>${h(ctx.group)}</span>${button('group','×','aria-label="Remove grouping" data-value=""')}</span>` : '';
  let search = browsable ? `<form class="searchbox" role="search" id="search">${filterLabel?'<span class="search-chip">'+h(filterLabel)+'</span>':''}${customChip}${groupChip}<input type="search" name="query" aria-label="Search for records" placeholder="Search..." value="${h(ctx.query)}"><button aria-label="Search">${icon('f002')}</button></form>` : '';
  if(ctx.model==='repair_jobs') ({search,searchActions}=renderRepairJobToolbar(ctx,{button,dropdown,icon}));
  return `<section class="control"><div class="breadcrumb">${title}</div>${search}<div class="control-actions">${actions}</div><div class="search-actions">${searchActions}</div></section>`;
}
function render() {
  if (!ctx.user || !ctx.module) return;
  const scroll = root.querySelector('.content');
  const key = [ctx.module.id,ctx.model,ctx.record?.id || (ctx.edit?'new':'list'),ctx.chargeSide || ctx.view].join('/');
  const pos = scroll?.dataset.key===key ? [scroll.scrollLeft,scroll.scrollTop] : [0,0];
  const openColumns=scroll?.dataset.key===key ? scroll.querySelector('.optional-columns[open]') : null;
  const focusedColumn=openColumns?.querySelector('input:focus')?.dataset.field;
  const columnScroll=openColumns?.querySelector('.optional-column-menu').scrollTop;
  let content;
  if (ctx.loading) content = '<div class="loading">Loading…</div>';
  else if (ctx.error) content = `<div class="error" role="alert">${h(ctx.error)} ${button('retry','Reload')}</div>`;
  else if(ctx.def.view==='administration')content=isIntegration(ctx.model)?renderIntegration(ctx):renderAdministration(ctx);
  else if(ctx.model==='charge_assignment') content=renderChargeAssignment(ctx);
  else if(isBankStatementScreen(ctx.model)) content=renderBankStatementScreen(ctx);
  else if(isDocumentImport(ctx.model)) content=renderDocumentImport(ctx);
  else if(ctx.chargeSide) content=renderJobCharges(ctx);
  else content = isForm() ? renderForm(ctx) : renderCollection(ctx);
  const workspace=root.querySelector('.workspace');
  const left=workspace?.scrollLeft || 0;
  root.innerHTML = sidebar()+`<main class="workspace" data-model="${h(ctx.model)}">${topbar()}${control()}<section class="content" data-key="${h(key)}">${content}</section></main>`;
  root.querySelector('.workspace').scrollLeft=left;
  document.title = (ctx.chargeSide ? jobChargeSides[ctx.chargeSide].title : ctx.def.title)+' · Cargo ERP';
  root.querySelector('.content').scrollTo(...pos);
  const columnMenu=root.querySelector('.optional-columns');
  if (openColumns && columnMenu) {
    columnMenu.open=true;
    columnMenu.querySelector('.optional-column-menu').scrollTop=columnScroll;
    if (focusedColumn) [...columnMenu.querySelectorAll('input')].find(input=>input.dataset.field===focusedColumn)?.focus({preventScroll:true});
  }
  const groupForm=root.querySelector('.job-group-form');
  if (groupForm) groupForm.onsubmit=event=>{
    event.preventDefault();
    return setJobGroup(groupForm.elements.field.value);
  };
  const filterForm=root.querySelector('.custom-filter-form');
  if (filterForm) bindCustomFilter(filterForm,ctx.def,ctx.model,conditions=>{
    Object.assign(ctx,{conditions,legacyFilter:null,page:1,selectedIds:[]});
    return refresh();
  });
  if(ctx.model==='report_invoice_analysis')drawInvoiceCharts(root,ctx.report,ctx.invoiceChart);
  const edi=root.querySelector('.edi-dialog');
  if(edi){
    edi.addEventListener('cancel',event=>{
      event.preventDefault();
      edi.querySelector('[data-action="document-import-cancel"]').click();
    });
    const file=edi.querySelector('#document-file');
    file.addEventListener('change',()=>{edi.querySelector('output').textContent=file.files[0]?.name || '';});
    edi.showModal();
  }
}
function setJobGroup(group) {
  Object.assign(ctx,{group,page:1,selectedIds:[]});
  return refresh();
}
function closeMenus() {
  root.querySelectorAll('.dropdown.open').forEach(el => { el.classList.remove('open'); el.firstElementChild.setAttribute('aria-expanded','false'); });
}
async function save() {
  captureForm(ctx);
  const missing = ctx.def.required?.find(key => !String(ctx.draft[key] ?? '').trim());
  if (missing) throw Error(missing+' is required.');
  const record = ctx.record
    ? await api(currentPath(),'PUT',{values:ctx.draft,version:ctx.record.version})
    : await api(recordsPath(),'POST',{values:ctx.draft});
  ctx.edit=false;dirty=false;
  navigate(ctx.def.saveDestination || ctx.model,record.id);
  notify('Saved '+record.number);
  return record;
}
function changeStatus(target,record=ctx.record) {
  const allowed = ctx.def.transitions?.[record?.state] || [];
  if (!allowed.length) return notify('No further status changes are available.');
  const options = allowed.map(state=>`<option ${state===target?'selected':''}>${h(state)}</option>`).join('');
  modal('Change Status',`<label for="next-state">Status</label><select id="next-state" name="state">${options}</select><label for="reason">Reason</label><textarea id="reason" name="reason"></textarea>`,async form=>{
    await api(recordsPath()+'/'+record.id+'/transition','POST',{version:record.version,...Object.fromEntries(new FormData(form))});
    await refresh();
  },'Apply');
}
function importCsv() {
  modal('Import records','<label for="csv">CSV file</label><input id="csv" name="csv" type="file" accept=".csv,text/csv" required><p>Use the field names shown on the form as column headers. Each row creates a record.</p>',async form=>{
    const file=form.elements.csv.files[0];
    if (file.size>2*1024*1024) throw Error('Choose a CSV smaller than 2 MB.');
    const records=parseCsv(await file.text()).map(row=>({...ctx.def.defaults,...row}));
    const result=await api('/api/import/'+ctx.model,'POST',{records});
    ctx.page=1;
    await refresh();
    notify('Imported '+result.count+' records.');
  },'Import');
}
async function action(name, el) {
  if (name==='job-charge-open' && isSeaJobList(ctx.model) && ctx.record && Object.hasOwn(jobChargeSides,el.dataset.side)) {
    location.hash=pathFor(ctx.module.id,ctx.model,ctx.record.id)+'/charges/'+el.dataset.side;
    return;
  }
  if (ctx.chargeSide && ctx.jobChargeSheet && name.startsWith('job-charge-')) {
    const saved=await jobChargeAction(name,el,ctx);
    if(saved || name==='job-charge-discard')dirty=false;
    return;
  }
  if(name.startsWith('admin-'))return administrationUIAction(name,el,ctx);
  if(name.startsWith('integration-'))return integrationUIAction(name,el,ctx);
  if(name.startsWith('document-import-'))return documentImportAction(name,el,ctx);
  if(name.startsWith('ledger-')&&ctx.record&&!ctx.edit)return ledgerWorkflowAction(name,ctx);
  if(name.startsWith('assignment-')) return chargeAssignmentAction(name,el,ctx);
  const value = el.dataset.value;
  switch(name) {
    case 'invoice-report-view': ctx.invoiceView=value;return render();
    case 'invoice-report-chart': ctx.invoiceChart=value;return render();
    case 'maintenance-repair': {
      ctx.pendingRepair={'Maintenance Request':ctx.record.number,Subjects:ctx.record.values.Subjects,'Requested By':ctx.record.values['Requested By'] || ctx.user.name};
      return navigate('repairs','new');
    }
    case 'maintenance-checklist': {
      const checklist=await api('/api/maintenance/checklist','POST',{requestType:ctx.draft['Request Type'],lines:ctx.draft.lines});
      if(!checklist.count)return notify('No saved checklist items match this request type.');
      ctx.draft.lines=checklist.lines;dirty=true;render();return notify('Inspection checklist loaded.');
    }
    case 'comm-due': return communicationAction(name,el,ctx);
    case 'job-movements': ctx.pendingJob=ctx.record.number;return navigate('container_movements');
    case 'record': return ctx.def.inlineEdit ? collectionAction('collection-inline-edit',el,ctx) : navigate(ctx.model,el.dataset.id);
    case 'new': return ctx.def.inlineEdit ? collectionAction('collection-inline-new',el,ctx) : navigate(ctx.model,'new');
    case 'edit': ctx.edit=true; ctx.draft=structuredClone(ctx.record.values); return render();
    case 'discard': ctx.edit=false; dirty=false; return ctx.record ? refresh() : navigate(ctx.def.saveDestination || ctx.model);
    case 'save': return save();
    case 'print': return window.print();
    case 'shipping-document': {
      modal('Document preview',renderShippingDocument(ctx.record,value,ctx.manifestData));
      const print=document.createElement('button');
      print.type='button';print.className='primary';print.textContent='Print / Save as PDF';
      print.onclick=()=>window.print();
      dialog.querySelector('footer').prepend(print);
      return;
    }
    case 'status': return changeStatus(el.dataset.state,ctx.record || await save());
    case 'archive': return modal('Archive record',`<p>Archive ${h(ctx.record.number)}?</p>`,async()=>{
      await api(currentPath()+'/archive','POST',{version:ctx.record.version});
      navigate(ctx.model);
    },'Archive');
    case 'restore': await api(currentPath()+'/restore','POST',{version:ctx.record.version});await refresh();return notify('Record restored.');
    case 'convert': {
      const job=await api(currentPath()+'/convert','POST',{version:ctx.record.version});
      return navigate('export_jobs',job.id);
    }
    case 'filter':
      Object.assign(ctx,{stateFilter:value,archived:false,preset:'',page:1,selectedIds:[]});
      if (!value) Object.assign(ctx,{conditions:[],legacyFilter:null});
      return refresh();
    case 'preset': Object.assign(ctx,{preset:value,stateFilter:'',page:1,selectedIds:[]});return refresh();
    case 'clear-custom-filter': Object.assign(ctx,{conditions:[],legacyFilter:null,page:1,selectedIds:[]});return refresh();
    case 'archived': ctx.archived=!ctx.archived;ctx.page=1;ctx.selectedIds=[];return refresh();
    case 'group':
      if (isSeaJobList(ctx.model)) return setJobGroup(value===ctx.group?'':value);
      ctx.group=value;ctx.collapsedGroups=[];return render();
    case 'job-group-toggle':
      if (ctx.jobGroupPages.delete(value)) return render();
      return loadJobGroup(value,1);
    case 'job-group-page': return loadJobGroup(value,Number(el.dataset.page));
    case 'job-column': {
      const field=el.dataset.field;
      if (!isSeaJobList(ctx.model) || !optionalJobColumns.includes(field)) return;
      ctx.optionalColumns=ctx.optionalColumns.filter(column=>column!==field);
      if (el.checked) ctx.optionalColumns.push(field);
      localStorage.setItem(columnPreferenceKey(),JSON.stringify(ctx.optionalColumns));
      return render();
    }
    case 'view': ctx.view=value;return render();
    case 'previous': ctx.page=Math.max(ctx.page-1,1);return refresh();
    case 'next': ctx.page++;return refresh();
    case 'save-search': {
      const {query,stateFilter,group,view,archived,preset,conditions,legacyFilter}=ctx;
      localStorage.setItem('search:'+ctx.model,JSON.stringify({query,stateFilter,group,view,archived,preset,conditions,legacyFilter}));
      return notify('Search saved.');
    }
    case 'load-search': {
      const saved=localStorage.getItem('search:'+ctx.model);
      if (!saved) return notify('No saved search for this screen.');
      const {query,stateFilter,group,view,archived,preset,conditions=[],searchField,contains,legacyFilter}=JSON.parse(saved);
      const legacy=legacyFilter || (searchField && contains ? {field:searchField,contains} : null);
      Object.assign(ctx,{query,stateFilter,group,view,archived,preset,conditions:normalizeListFilters(ctx.def,conditions,ctx.model),legacyFilter:legacy,page:1,selectedIds:[]});
      return refresh();
    }
    case 'import': return importCsv();
    case 'retry': return refresh();
    case 'logout': await api('/api/logout','POST',{});generation++;ctx.user=null;ctx.csrf=null;return login();
    default: if (isForm()) return formAction(name,el,ctx); return collectionAction(name,el,ctx);
  }
}
root.addEventListener('click',async event=>{
  if (event.target.closest('.custom-filter,.custom-group,.optional-columns')) return;
  const el=event.target.closest('[data-action]');
  if (event.target.closest('.sidebar nav a')) root.classList.remove('sidebar-visible');
  if (el?.dataset.action==='dropdown') {
    const menu=el.parentElement;
    const open=!menu.classList.contains('open');
    closeMenus();
    menu.classList.toggle('open',open);
    el.setAttribute('aria-expanded',String(open));
    return;
  }
  closeMenus();
  if (!el || busy || el.disabled || el.matches('input,select,textarea')) return;
  event.preventDefault();
  busy=true;
  try { if (ctx.edit) captureForm(ctx); await action(el.dataset.action,el); }
  catch(error) {
    const area=el.closest('.edi-dialog')?.querySelector('[role=alert]');
    if(area){area.textContent=error.message;area.hidden=false;}
    else notify(error.message);
  }
  finally { busy=false; }
});
document.addEventListener('change',async event=>{
  const el=event.target;
  if (!el.dataset.action) return;
  try { await action(el.dataset.action,el); } catch(error) { notify(error.message); }
});
root.addEventListener('input',event=>{
  if (event.target.dataset.action==='comm-draft') {
    communicationAction('comm-draft',event.target,ctx).catch(error=>notify(error.message));return;
  }
  if (ctx.edit || ctx.inlineEdit || ctx.jobChargeDraft) dirty=true;
  if (event.target.dataset.action==='form-value') formAction('form-value',event.target,ctx).catch(error=>notify(error.message));
});
root.addEventListener('submit',event=>{
  if(event.target.matches('[data-job-charge-editor]')) {
    event.preventDefault();
    root.querySelector('[data-action="job-charge-save"]')?.click();
    return;
  }
  if(event.target.matches('[data-admin-search]')) {
    event.preventDefault();
    ctx.adminQuery=event.target.elements.query.value.trim();
    render();
    return;
  }
  if(event.target.matches('[data-accounting-filters]') && event.submitter?.name!=='format') {
    event.preventDefault();
    collectionAction('financial-report-run',event.target,ctx).catch(error=>notify(error.message));
    return;
  }
  if(event.target.matches('[data-assignment-filters]')) {
    event.preventDefault();
    const button=event.target.querySelector('[data-action="assignment-preview"]');
    if(button && !button.disabled)button.click();
    return;
  }
  if (event.target.id !== 'search') return;
  event.preventDefault();ctx.query=event.target.elements.query.value.trim();ctx.page=1;ctx.selectedIds=[];refresh();
});
window.addEventListener('hashchange',()=>{
  if (!dirty || (!ctx.edit && !ctx.inlineEdit && !ctx.jobChargeDraft)) return loadRoute();
  const destination=location.hash;
  history.replaceState(null,'',location.pathname+location.search+currentHash);
  modal('Discard unsaved changes?','<p>Your edits have not been saved.</p>',async()=>{
    dirty=false;ctx.inlineEdit=null;location.hash=destination;
  },'Discard');
});
window.addEventListener('beforeunload',event=>{
  if (dirty && (ctx.edit || ctx.inlineEdit || ctx.jobChargeDraft)) {event.preventDefault();event.returnValue='';}
});
document.addEventListener('keydown',event=>{if(event.key==='Escape')closeMenus();});
try {
  const invite=location.hash.match(/^#\/activate\/([a-f0-9]{64})$/)?.[1];
  if(invite)activationPage(root,invite,api,login);
  else {
    Object.assign(ctx,await api('/api/session'));
    if (ctx.user) await start(); else login();
  }
} catch(error) { root.textContent=error.message; }
