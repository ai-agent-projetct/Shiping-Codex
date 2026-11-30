import { escape as esc, money, recordValue } from './logic.mjs';
import { isReportModel, renderFinancialReport, financialReportAction } from './reports.mjs';
import { isOperationReportModel, renderOperationReport, operationReportAction } from './operation-reports.mjs';
import { renderDiscussCommunication, communicationAction } from './communication.mjs';
import { bankStatementAction } from './bank-statements.mjs';
import { isSeaJobList, optionalJobColumns } from './job-lists.mjs';

const icon = hex => `<i class="fa" aria-hidden="true">&#x${hex};</i>`;
const action = (name, text, attrs = '') => `<button type="button" data-action="${esc(name)}" ${attrs}>${text}</button>`;
const value = (record, field) => recordValue(record, field);
const amountFields = /(?:Amount|Total|Profit|Price|Revenue|Cost|Balance)$/;
const empty = () => '<div class="empty"><h2>No records available!</h2><p>Create a record to get started.</p></div>';
const badge = state => `<span class="badge ${/Approved|Posted|Completed|DONE/.test(state) ? 'green' : /Rejected|Cancelled/.test(state) ? 'red' : 'blue'}">${esc(state)}</span>`;
const recordLink = (record, label) => `<a href="#${encodeURIComponent(record.model)}/${record.id}" data-action="record" data-id="${record.id}">${esc(label)}</a>`;

function displayValue(record, field) {
  const v = value(record, field);
  if (['State', 'Status'].includes(field)) return badge(v);
  if (Array.isArray(v)) return esc(v.join(', '));
  if (typeof v === 'object' && v !== null) return esc(JSON.stringify(v));
  if (amountFields.test(field) && v !== '') return `${esc(money(v))} ${esc(record.values.Currency || 'Rs.')}`;
  return esc(v);
}

function sortedRecords(ctx) {
  if (!ctx.sortField || isSeaJobList(ctx.model)) return ctx.records || [];
  const field = ctx.sortField;
  const direction = ctx.sortDirection === 'desc' ? -1 : 1;
  return [...ctx.records].sort((a, b) => String(value(a, field)).localeCompare(String(value(b, field)), undefined, { numeric: true, sensitivity: 'base' }) * direction);
}

function renderTable(ctx, records = sortedRecords(ctx), groups) {
  const jobList=isSeaJobList(ctx.model);
  const defaults=ctx.def.columns?.length ? ctx.def.columns : ['Number'];
  const columns=jobList ? [...defaults,...optionalJobColumns.filter(field=>ctx.optionalColumns?.includes(field) && !defaults.includes(field))] : defaults;
  const visible=groups ? groups.flatMap(group=>ctx.jobGroupPages?.get(group.value)?.records || []) : records;
  const selected = new Set(ctx.selectedIds || []);
  const header = columns.map(field => `<th scope="col"><button class="link" data-action="collection-sort" data-field="${esc(field)}" aria-label="Sort by ${esc(field)}">${esc(field)} ${ctx.sortField === field ? icon(ctx.sortDirection === 'desc' ? 'f0dd' : 'f0de') : ''}</button></th>`).join('');
  const chooser=jobList ? `<th class="job-column-settings" scope="col"><details class="optional-columns"><summary aria-label="Optional columns" title="Optional columns">${icon('f142')}</summary><div class="optional-column-menu">${optionalJobColumns.map(field=>`<label><input type="checkbox" data-action="job-column" data-field="${esc(field)}" ${columns.includes(field)?'checked':''}>${esc(field)}</label>`).join('')}</div></details></th>` : '';
  const rows = list => list.map(record => `<tr data-action="record" data-id="${record.id}"><td><input type="checkbox" aria-label="Select ${esc(record.number)}" data-action="collection-select" data-id="${record.id}" ${selected.has(record.id) ? 'checked' : ''}></td>${columns.map((field, i) => `<td>${i === 0 ? recordLink(record, value(record, field) || record.number) : displayValue(record, field)}</td>`).join('')}${jobList?'<td></td>':''}</tr>`).join('');
  const emptyRow=jobList ? `<tbody><tr><td colspan="${columns.length+2}">No records available</td></tr></tbody>` : '';
  const body=groups ? groups.map(group=>{
    const page=ctx.jobGroupPages?.get(group.value);
    const attrs=`data-value="${esc(group.value)}"`;
    const settings=`class="job-group-toggle" aria-expanded="${Boolean(page)}" ${attrs}`;
    const index=page ? `${(page.page-1)*page.limit+1}–${Math.min(page.page*page.limit,page.total)} / ${page.total}` : '';
    const pager=page && page.total>page.limit ? `<span class="job-group-pager">${index}${action('job-group-page',icon('f053'),`${attrs} data-page="${page.page-1}" aria-label="Previous group page" ${page.page===1?'disabled':''}`)}${action('job-group-page',icon('f054'),`${attrs} data-page="${page.page+1}" aria-label="Next group page" ${page.page*page.limit>=page.total?'disabled':''}`)}</span>` : '';
    return `<tbody><tr class="job-group"><th colspan="${columns.length+2}" scope="rowgroup">${action('job-group-toggle',icon(page?'f0d7':'f0da')+' '+esc(group.value || 'Undefined')+` (${group.count})`,settings)}${pager}</th></tr>${page?rows(page.records):''}</tbody>`;
  }).join('') : `<tbody>${rows(records)}</tbody>`;
  return `<table class="record-table"><thead><tr><th scope="col"><input type="checkbox" aria-label="Select all displayed records" data-action="collection-select-all" ${visible.length && visible.every(r => selected.has(r.id)) ? 'checked' : ''}></th>${header}${chooser}</tr></thead>${(groups?.length ?? records.length) ? body : emptyRow}</table>`;
}

function groupRecords(ctx) {
  const grouping = ctx.group || (ctx.model === 'bookings' ? 'State' : '');
  if (!grouping) return null;
  const groups = new Map();
  for (const record of sortedRecords(ctx)) {
    const key = String(['State', 'Status'].includes(grouping) ? record.state : value(record, grouping) || 'Undefined');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  return groups;
}

function renderList(ctx) {
  if (ctx.def.inlineEdit) return renderInlineList(ctx);
  if (isSeaJobList(ctx.model)) return renderTable(ctx,sortedRecords(ctx),ctx.jobGroups);
  if (!ctx.records?.length) return empty();
  if (!ctx.group) return renderTable(ctx);
  const groups = groupRecords(ctx);
  return [...groups].map(([name, records]) => `<section><button class="link" style="display:block;width:100%;text-align:left;padding:13px 17px;background:#eee" data-action="collection-collapse" data-group="${esc(name)}" aria-expanded="${!ctx.collapsedGroups?.includes(name)}">${icon(ctx.collapsedGroups?.includes(name) ? 'f0da' : 'f0d7')} ${esc(name)} (${records.length})</button>${ctx.collapsedGroups?.includes(name) ? '' : renderTable(ctx, records)}</section>`).join('');
}

function renderInlineList(ctx) {
  const columns = ctx.def.columns || [];
  const editing = ctx.inlineEdit?.model === ctx.model ? ctx.inlineEdit : null;
  const opening=ctx.model==='opening_balance_of_chart_of_account';
  const row = record => {
    const cells=columns.map((field,i)=>{
      if(ctx.def.fieldTypes?.[field]==='boolean')return `<td><input type="checkbox" aria-label="${esc(field)}" disabled ${record.values[field]===true||record.values[field]==='true'?'checked':''}></td>`;
      if(opening&&ctx.def.fieldTypes?.[field]==='money')return `<td class="right">${esc(money(record.values[field] ?? 0))}</td>`;
      const label=displayValue(record,field);
      return `<td>${i===0&&!record.archived?action('collection-inline-edit',label || esc(record.number),`class="link" data-id="${record.id}"`):label}</td>`;
    });
    const edit=record.archived?'':action('collection-inline-edit',icon('f040'),`data-id="${record.id}" aria-label="Edit ${esc(record.number)}"`);
    const setup=opening?`<a class="link" href="#/accounting/chart_of_accounts/${record.id}">Setup</a>`:'';
    return `<tr>${cells.join('')}<td>${edit}${setup}</td></tr>`;
  };
  const editor = edit => `<tr data-inline-editor>${columns.map((field,i) => {
    const attrs=`data-action="collection-inline-value" data-field="${esc(field)}" aria-label="${esc(field)}"`;
    const type=ctx.def.fieldTypes?.[field];
    if(type==='boolean')return `<td><input type="checkbox" ${attrs} ${edit.values[field]===true||edit.values[field]==='true'?'checked':''}></td>`;
    const options=ctx.def.choices?.[field],list=`inline-options-${i}`;
    return `<td><input type="text" ${attrs} value="${esc(edit.values[field])}" ${ctx.def.required?.includes(field)?'required':''} ${type==='money'?'inputmode="decimal"':''} ${options?`list="${list}"`:''}>${options?`<datalist id="${list}">${options.map(option=>`<option value="${esc(option)}"></option>`).join('')}</datalist>`:''}</td>`;
  }).join('')}<td>${action('collection-inline-save', 'Save', 'class="primary"')}${action('collection-inline-discard', 'Discard')}</td></tr>`;
  return `<table class="record-table"><thead><tr>${columns.map(field => `<th scope="col">${esc(field)}</th>`).join('')}<th scope="col">Actions</th></tr></thead><tbody>${sortedRecords(ctx).map(record => editing?.id === record.id ? editor(editing) : row(record)).join('')}${editing && !editing.id ? editor(editing) : ''}<tr><td colspan="${columns.length + 1}">${action('collection-inline-new', 'Add a line', 'class="add-line"')}</td></tr></tbody></table>`;
}

function bookingCard(record) {
  const values = record.values;
  const route = values.Origin || values.Destination ? `<div class="route">${icon('f21a')} ${esc(values.Origin || '')} ${icon('f061')} ${esc(values.Destination || '')}</div>` : '';
  return `<button type="button" class="card" data-action="record" data-id="${record.id}"><h3>${esc(record.number)}</h3>${route}<div class="customer">${icon('f007')} ${esc(values.Customer || '')}</div></button>`;
}

function renderBookingKanban(ctx) {
  const grouped = groupRecords(ctx) || new Map();
  const names = !ctx.group || ['State', 'Status'].includes(ctx.group) ? ctx.def.states || [] : [...grouped.keys()];
  return `<div class="kanban">${names.map(name => `<section class="kanban-column" aria-label="${esc(name)}"><div class="kanban-title">${esc(name)} <span>${grouped.get(name)?.length || 0}</span></div>${(grouped.get(name) || []).map(bookingCard).join('')}</section>`).join('')}</div>`;
}

function renderContacts(ctx) {
  if (!ctx.records?.length) return empty();
  return `<div class="contact-grid">${ctx.records.map(record => {
    const v = record.values;
    return `<button type="button" class="card" data-action="record" data-id="${record.id}"><span class="contact-avatar" aria-hidden="true">&#xf007;</span><div><h3>${esc(v.Name || record.number)}</h3>${v['Party Types'] ? `<p class="muted">${esc(v['Party Types'])}</p>` : ''}${v.Country ? `<p>${esc(v.Country)}</p>` : ''}${v.Email ? `<p>${esc(v.Email)}</p>` : ''}${v.Phone ? `<p>${esc(v.Phone)}</p>` : ''}</div></button>`;
  }).join('')}</div>`;
}

function renderCards(ctx) {
  if (!ctx.records?.length) return empty();
  return `<div class="contact-grid">${ctx.records.map(record => `<button class="card" type="button" data-action="record" data-id="${record.id}"><div><h3>${esc(record.number)}</h3>${(ctx.def.columns || []).slice(0, 4).map(field => `<p><strong>${esc(field)}:</strong> ${displayValue(record, field)}</p>`).join('')}</div></button>`).join('')}</div>`;
}

function renderDashboard(ctx) {
  const r = ctx.report || {};
  const metric = (label, number) => `<p><span>${esc(label)}</span><strong>${esc(number)}</strong></p>`;
  const journals = (r.journals || []).map(journal => {
    const title = ctx.catalog.models[journal.model]?.title || journal.model;
    return `<section class="journal-card"><h3>${esc(journal.journal)} <small>${esc(journal.currency)}</small></h3><div class="journal-body">${action('collection-model', esc(title), `data-model="${esc(journal.model)}" class="primary"`)}${metric('Draft records', journal.draftCount)}${metric('Draft total', `${money(journal.draftTotal)} ${journal.currency}`)}${metric('Posted records', journal.postedCount)}${metric('Posted total', `${money(journal.postedTotal)} ${journal.currency}`)}</div></section>`;
  }).join('');
  const noInvoices = !r.journals?.length ? `<section class="journal-card"><h3>Customer Invoices</h3><div class="journal-body">${action('collection-model', 'Invoices', 'data-model="invoices" class="primary"')}<p class="muted">No local invoice or bill totals to display.</p></div></section>` : '';
  return `<div class="dashboard-grid">${journals}${noInvoices}<section class="journal-card"><h3>Accounting shortcuts</h3><div class="journal-body"><div class="line-tools">${action('collection-model', 'Invoices', 'data-model="invoices"')}${action('collection-model', 'Vendor Bills', 'data-model="bills"')}${action('collection-model', 'Trial Balance', 'data-model="report_trial_balance"')}</div></div></section></div><p class="muted" style="margin:0 16px 20px">Local totals by document type, journal and currency.</p>`;
}

function renderDiscuss(ctx) {
  const active = ctx.discussTab || 'Inbox';
  return `<div class="tabs" style="margin:0;padding-left:8px">${['Inbox', 'Starred', 'History'].map(name => action('collection-discuss', esc(name), `data-tab="${esc(name)}" class="${active === name ? 'active' : ''}" aria-pressed="${active === name}"`)).join('')}</div><div style="display:flex;height:calc(100% - 38px)"><nav aria-label="Mailboxes" style="width:190px;flex:none;border-right:1px solid #ddd;background:#fff;padding:20px"><p>${icon('f01c')} Mailboxes</p><p>${icon('f007')} Chat</p><p>${icon('f0c0')} Channel</p></nav><section style="flex:1"><div style="padding:12px;background:white;border-bottom:1px solid #ddd">${icon('f01c')} ${esc(active)}</div><div class="empty"><h2>${active === 'Inbox' ? 'Congratulations, your inbox is empty' : `No ${active.toLowerCase()} messages`}</h2><p>${active === 'Inbox' ? 'New messages appear here.' : 'There are no local messages in this mailbox.'}</p></div><p class="muted" style="padding:15px">Live source messaging is not connected. Record notes are stored in each record’s activity history.</p></section></div>`;
}

function renderCoverage(ctx) {
  return `<section class="coverage"><h2>${esc(ctx.def.title)}</h2><p>This section is present in the original app’s navigation. Its complete fields and workflow have not yet been captured, so it is not implemented in this build.</p><p>It remains on the coverage checklist. No source records or integrations are changed here.</p><table class="coverage-list"><tbody><tr><th scope="row">Source coverage</th><td>Menu inspected</td></tr><tr><th scope="row">Working clone</th><td>Pending</td></tr></tbody></table></section>`;
}

const localDateKey = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
function parseDate(value) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
function calendarDate(ctx) {
  return parseDate(ctx.calendarDate) || new Date();
}
function dayRecords(ctx, date) {
  return (ctx.records || []).filter(r => {
    const start = parseDate(r.values['Starting at']);
    return start && localDateKey(start) === localDateKey(date);
  });
}
function eventLink(record) {
  const start = parseDate(record.values['Starting at']);
  const time = record.values['All Day'] ? 'All day' : start?.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) || '';
  return `<a class="event" href="#meetings/${record.id}" data-action="record" data-id="${record.id}">${esc(time)} ${esc(record.values['Meeting Subject'] || record.number)}</a>`;
}
function calendarMonth(ctx, anchor) {
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const start = new Date(first); start.setDate(1 - first.getDay());
  const today = localDateKey(new Date());
  return `<div class="calendar-grid">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => `<div class="calendar-head">${d}</div>`).join('')}${Array.from({ length: 42 }, (_, i) => {
    const day = new Date(start); day.setDate(start.getDate() + i);
    return `<div class="calendar-day ${localDateKey(day) === today ? 'today' : ''}" ${day.getMonth() !== anchor.getMonth() ? 'style="background:#f5f5f5"' : ''}><strong>${day.getDate()}</strong>${dayRecords(ctx, day).map(eventLink).join('')}</div>`;
  }).join('')}</div>`;
}
function calendarWeek(ctx, anchor, oneDay) {
  const start = new Date(anchor);
  if (!oneDay) start.setDate(start.getDate() - start.getDay());
  const days = Array.from({ length: oneDay ? 1 : 7 }, (_, i) => {
    const day = new Date(start); day.setDate(start.getDate() + i); return day;
  });
  return `<table class="record-table" style="table-layout:fixed;min-width:${oneDay ? '600' : '850'}px"><thead><tr><th scope="col" style="width:65px">${esc(oneDay ? '' : 'Week')}</th>${days.map(day => `<th scope="col" style="text-align:center">${esc(day.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' }))}</th>`).join('')}</tr></thead><tbody><tr><th scope="row">All day</th>${days.map(day => `<td>${dayRecords(ctx, day).filter(r => r.values['All Day']).map(eventLink).join('')}</td>`).join('')}</tr>${Array.from({ length: 24 }, (_, hour) => `<tr style="height:48px"><th scope="row" class="muted">${String(hour).padStart(2, '0')}:00</th>${days.map(day => `<td style="vertical-align:top;border-left:1px solid #ddd">${dayRecords(ctx, day).filter(r => !r.values['All Day'] && parseDate(r.values['Starting at'])?.getHours() === hour).map(eventLink).join('')}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
function renderCalendar(ctx) {
  const date = calendarDate(ctx);
  const mode = ctx.calendarMode || 'Week';
  const heading = mode === 'Year' ? String(date.getFullYear()) : date.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', ...(mode === 'Day' ? { day: 'numeric' } : {}) });
  const controls = `<div class="calendar-controls">${action('new', 'Add', 'class="primary"')}${action('collection-calendar-prev', icon('f060'), 'aria-label="Previous"')}${action('collection-calendar-today', 'Today')}${action('collection-calendar-next', icon('f061'), 'aria-label="Next"')}<strong style="padding:7px 16px">${esc(heading)}</strong><span style="margin-left:auto;white-space:nowrap">${['Day', 'Week', 'Month', 'Year'].map(name => action('collection-calendar-mode', name, `data-mode="${name}" class="${name === mode ? 'active' : ''}" aria-pressed="${name === mode}"`)).join('')}</span></div>`;
  let content;
  if (mode === 'Year') {
    content = `<div class="dashboard-grid">${Array.from({ length: 12 }, (_, i) => {
      const month = new Date(date.getFullYear(), i, 1);
      const count = (ctx.records || []).filter(r => { const d = parseDate(r.values['Starting at']); return d && d.getFullYear() === date.getFullYear() && d.getMonth() === i; }).length;
      return `<button class="journal-card" style="min-height:100px" data-action="collection-calendar-month" data-month="${i}"><h3>${esc(month.toLocaleDateString('en-GB', { month: 'long' }))}</h3><p>${count} meeting${count === 1 ? '' : 's'}</p></button>`;
    }).join('')}</div>`;
  } else content = mode === 'Month' ? calendarMonth(ctx, date) : calendarWeek(ctx, date, mode === 'Day');
  return controls + content + (ctx.total > ctx.records.length ? '<p class="notice">Only meetings on this page are shown. Use the record pager to inspect more.</p>' : '');
}

export function renderCollection(ctx) {
  if (isOperationReportModel(ctx.model)) return renderOperationReport(ctx);
  if (isReportModel(ctx.model)) return renderFinancialReport(ctx);
  if (ctx.def.view==='directory') {
    const entries=ctx.module.menus.find(menu=>menu.model===ctx.model)?.items || [];
    return `<nav class="coverage" aria-label="${esc(ctx.def.title)}"><ul>${entries.map(entry=>`<li><a href="#/${encodeURIComponent(ctx.module.id)}/${encodeURIComponent(entry.model)}">${esc(entry.label)}</a></li>`).join('')}</ul></nav>`;
  }
  if (ctx.def.coverage === 'menu-only') return renderCoverage(ctx);
  if (ctx.model === 'discuss') return renderDiscussCommunication(ctx);
  if (ctx.model === 'accounting_dashboard') return renderDashboard(ctx);
  if (ctx.model==='opening_balance_of_chart_of_account') return '<p class="notice">Opening amounts are saved as drafts. Post a balanced Journal Entry to record opening balances in the ledger.</p>'+renderInlineList(ctx);
  if ((ctx.view || ctx.def.view) === 'calendar') return renderCalendar(ctx);
  if ((ctx.view || ctx.def.view) === 'kanban') return ctx.model === 'bookings' ? renderBookingKanban(ctx) : ctx.model === 'contacts' || ctx.model === 'carrier_agent' ? renderContacts(ctx) : renderCards(ctx);
  return renderList(ctx);
}

export async function collectionAction(name, element, ctx) {
  if(name.startsWith('bank-'))return bankStatementAction(name,element,ctx);
  if (name.startsWith('comm-')) return communicationAction(name, element, ctx);
  if (name.startsWith('operation-report-')) return operationReportAction(name, element, ctx);
  if (name.startsWith('financial-report-')) return financialReportAction(name, element, ctx);
  const data = element.dataset;
  if (['collection-inline-new', 'collection-inline-edit'].includes(name) && ctx.inlineEdit?.model === ctx.model) {
    ctx.notify('Save or discard the current line first.'); return true;
  }
  if (name === 'collection-inline-new') {
    ctx.inlineEdit = {model:ctx.model, values:structuredClone(ctx.def.defaults || {})}; ctx.render(); return true;
  }
  if (name === 'collection-inline-edit') {
    const record = ctx.records.find(r => r.id === Number(data.id));
    if (!record) throw Error('Record is no longer on this page. Reload the list.');
    ctx.inlineEdit = {model:ctx.model, id:record.id, version:record.version, values:structuredClone(record.values)};
    ctx.render(); return true;
  }
  if (name === 'collection-inline-value') {
    if (ctx.inlineEdit?.model === ctx.model) ctx.inlineEdit.values[data.field] = element.type === 'checkbox' ? element.checked : element.value;
    return true;
  }
  if (name === 'collection-inline-discard') { ctx.inlineEdit = null; ctx.render(); return true; }
  if (name === 'collection-inline-save') {
    const edit = ctx.inlineEdit;
    if (!edit || edit.model !== ctx.model) return true;
    for (const input of element.closest('tr').querySelectorAll('[data-field]')) edit.values[input.dataset.field] = input.type === 'checkbox' ? input.checked : input.value;
    const missing = ctx.def.required?.find(field => !String(edit.values[field] ?? '').trim());
    if (missing) throw Error(`${missing} is required.`);
    const path = `/api/records/${encodeURIComponent(ctx.model)}${edit.id ? '/'+edit.id : ''}`;
    const saved = await ctx.api(path, edit.id ? 'PUT' : 'POST', {values:edit.values, ...(edit.id ? {version:edit.version} : {})});
    ctx.inlineEdit = null; await ctx.refresh(); ctx.notify(`Saved ${saved.number}`); return true;
  }
  if (name === 'collection-model') { await ctx.navigate(data.model); return true; }
  if (name === 'collection-sort') {
    ctx.sortDirection = ctx.sortField === data.field && ctx.sortDirection !== 'desc' ? 'desc' : 'asc';
    ctx.sortField = data.field;ctx.page=1;await ctx.refresh();return true;
  }
  if (name === 'collection-collapse') {
    const set = new Set(ctx.collapsedGroups || []);
    if (set.has(data.group)) set.delete(data.group); else set.add(data.group);
    ctx.collapsedGroups = [...set]; ctx.render(); return true;
  }
  if (name === 'collection-select' || name === 'collection-select-all') {
    const set = new Set(ctx.selectedIds || []);
    const ids = name === 'collection-select' ? [Number(data.id)] : [...element.closest('table').querySelectorAll('input[data-action="collection-select"]')].map(input=>Number(input.dataset.id));
    for (const id of ids) { if (element.checked) set.add(id); else set.delete(id); }
    ctx.selectedIds = [...set];ctx.render();return true;
  }
  if (name === 'collection-discuss') { ctx.discussTab = data.tab; ctx.render(); return true; }
  if (name.startsWith('collection-calendar-')) {
    const date = calendarDate(ctx);
    if (name === 'collection-calendar-mode') ctx.calendarMode = data.mode;
    else if (name === 'collection-calendar-month') { date.setMonth(Number(data.month), 1); ctx.calendarMode = 'Month'; }
    else if (name === 'collection-calendar-today') { ctx.calendarDate = new Date().toISOString(); ctx.render(); return true; }
    else if (['collection-calendar-prev', 'collection-calendar-next'].includes(name)) {
      const direction = name.endsWith('prev') ? -1 : 1;
      const mode = ctx.calendarMode || 'Week';
      if (mode === 'Year') date.setFullYear(date.getFullYear() + direction);
      else if (mode === 'Month') date.setMonth(date.getMonth() + direction, 1);
      else date.setDate(date.getDate() + direction * (mode === 'Day' ? 1 : 7));
    } else return false;
    ctx.calendarDate = date.toISOString(); ctx.render(); return true;
  }
  return false;
}
