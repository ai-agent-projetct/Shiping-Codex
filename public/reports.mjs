import { escape as esc, money } from './logic.mjs';
import { accountingReportSpecs } from './accounting-report-specs.mjs';
import { invoiceChartControls, invoiceChartMarkup } from './invoice-charts.mjs';

const models = {
  report_trial_balance:'trial_balance', report_general_ledger:'general_ledger', general_ledger:'general_ledger',
  report_partner_ledger:'partner_ledger', partner_ledger:'partner_ledger', report_tax_report:'tax_report',
  report_balance_sheet:'balance_sheet', report_profit_loss:'profit_loss',
  sales:'journal_sales',purchases:'journal_purchases',bank_and_cash:'journal_bank_cash',miscellaneous:'journal_miscellaneous',
  ...Object.fromEntries(Object.keys(accountingReportSpecs).map(kind=>['report_'+kind,kind]))
};
const titles = {trial_balance:'Trial Balance',general_ledger:'General Ledger',partner_ledger:'Partner Ledger',tax_report:'Tax Summary',balance_sheet:'Balance Sheet',profit_loss:'Profit & Loss',journal_sales:'Sales',journal_purchases:'Purchases',journal_bank_cash:'Bank and Cash',journal_miscellaneous:'Miscellaneous'};
const amounts = new Set(['Opening','Debit','Credit','Balance','Closing','Difference','Input Tax','Output Tax','Net Tax Liability','Assets','Liabilities','Equity','Current Earnings','Unclassified Net','Income','Expense','Net Profit','Total']);
export const isReportModel = model => Object.hasOwn(models,model);
const kindFor = ctx => models[ctx.model];
const filtersFor = ctx => accountingReportSpecs[kindFor(ctx)] ? ctx.accountingReportFilters?.[ctx.model] || {} : ctx.reportFilters || {};
const queryFor = ctx => new URLSearchParams({...filtersFor(ctx),page:ctx.reportPage || 1,limit:80});

export async function loadFinancialReport(ctx,format) {
  const kind = kindFor(ctx);
  if (!kind) throw Error('This report is not implemented.');
  const query=queryFor(ctx);
  if(format)query.set('format',format);
  return ctx.api(`/api/financial-reports/${kind}?${query}`);
}

const options = (items,current) => items.map(item => `<option value="${esc(item)}" ${item===current?'selected':''}>${esc(item)}</option>`).join('');
const isAmount = column => column.amount || amounts.has(column.key);
const cell = (column,value) => isAmount(column) && value!=='' && value!=null ? esc(money(value)) : esc(value);
function table(columns,rows,{details=false}={}) {
  return `<div class="lines-wrap"><table class="record-table"><thead><tr>${columns.map(c=>`<th scope="col">${esc(c.label)}</th>`).join('')}${details?'<th scope="col">Details</th>':''}</tr></thead><tbody>${rows.map(row=>`<tr>${columns.map(c=>`<td${isAmount(c)?' class="right"':''}>${['Number','Journal Entry'].includes(c.key) && row.recordId ? `<a href="#" data-action="financial-report-open" data-model="${esc(row.model)}" data-id="${row.recordId}">${esc(row[c.key])}</a>` : cell(c,row[c.key])}</td>`).join('')}${details?`<td>${row.Account?`<button class="link" data-action="financial-report-account" data-account="${esc(row.Account)}" data-currency="${esc(row.Currency)}">Open ledger</button>`:''}</td>`:''}</tr>`).join('')}${!rows.length?`<tr><td colspan="${columns.length+(details?1:0)}" class="muted">No posted journal entries match these filters.</td></tr>`:''}</tbody></table></div>`;
}

function renderAccountingControls(ctx,kind,report) {
  const spec=accountingReportSpecs[kind],filters=filtersFor(ctx),available=report?.options || {};
  const fields=Object.entries(spec.filters).map(([name,[label,settings]])=>{
    const id='report-'+name,value=filters[name] ?? report?.filters[name] ?? settings?.default ?? '';
    const attributes=`id="${id}" name="${name}" data-report-field="${name}"`;
    let input;
    if(settings?.type==='date')input=`<input type="date" ${attributes} value="${esc(value)}">`;
    else if(settings?.type==='checkbox')input=`<input type="checkbox" ${attributes} value="1" ${value===true||value==='1'?'checked':''}>`;
    else {
      const choices=[...(settings?.choices || available[name] || [])];
      if(value && !choices.includes(value))choices.push(value);
      input=`<select ${attributes}>${settings?.default?'':'<option value="">All</option>'}${options(choices,value)}</select>`;
    }
    return `<div class="field"><label for="${id}">${esc(label)}</label>${input}</div>`;
  });
  const disabled=ctx.reportLoading?'disabled':'';
  return `<form class="accounting-report-controls" data-report-filters data-accounting-filters action="/api/financial-reports/${kind}">
    <div class="line-tools"><button type="submit" class="accounting-report-apply" ${disabled}>${esc(spec.submitLabel || 'Apply')}</button>
    <button type="button" data-action="financial-report-print" class="primary" ${disabled}>PDF</button>
    <button name="format" value="xlsx" class="primary" ${disabled}>${esc(spec.exportLabel || 'Excel')}</button>
    <button type="button" class="accounting-report-apply" data-action="financial-report-reset" ${disabled}>Clear filters</button></div>
    <div class="field-grid">${fields.join('')}</div></form>`;
}

export function renderFinancialReport(ctx) {
  const kind=kindFor(ctx), report=ctx.report?.kind===kind?ctx.report:null, filters=filtersFor(ctx), choices=report?.options || {currencies:[],partners:[],accounts:[]};
  const disabled=ctx.reportLoading?'disabled':'';
  const filterSelect=(field,label,all,items=[])=>`<div class="field"><label for="report-${field}">${label}</label><select id="report-${field}" data-report-field="${field}"><option value="">${all}</option>${options(items,filters[field])}</select></div>`;
  const journalFilters=kind.startsWith('journal_')?filterSelect('company','Company','All companies',choices.companies)+filterSelect('journal','Journal','All journals',choices.journals):'';
  const controls=accountingReportSpecs[kind]?renderAccountingControls(ctx,kind,report):`<section data-report-filters class="coverage" style="max-width:none;margin:16px"><h2>${esc(titles[kind])}</h2><div class="field-grid"><div class="field"><label for="report-from">From</label><input id="report-from" type="date" data-report-field="from" value="${esc(filters.from || '')}"></div><div class="field"><label for="report-to">To / As of</label><input id="report-to" type="date" data-report-field="to" value="${esc(filters.to || '')}"></div>${filterSelect('currency','Currency','All currencies (separate)',choices.currencies)}${filterSelect('partner','Partner','All partners',choices.partners)}${filterSelect('account','Account','All accounts',choices.accounts)}${journalFilters}</div><div class="line-tools"><button class="primary" data-action="financial-report-run" ${disabled}>Run report</button><button data-action="financial-report-reset" ${disabled}>Clear filters</button>${report?`<a class="export-btn" href="/api/financial-reports/${kind}?${new URLSearchParams({...filters,format:'csv'})}">Download all rows (CSV)</a><button data-action="financial-report-print">Print</button>`:''}</div></section>`;
  if(ctx.reportLoading)return controls+'<p class="loading">Preparing posted ledger report…</p>';
  if(ctx.reportError)return controls+`<p class="error" role="alert">${esc(ctx.reportError)}</p>`;
  if(!report)return controls+'<p class="notice" style="margin:16px">Run this report to inspect local posted journal entries.</p>';
  const warnings=report.warnings.map(w=>`<p class="notice">${esc(w)}</p>`).join('');
  const totalColumns=[...new Set(report.totals.flatMap(row=>Object.keys(row)))].map(key=>({key,label:key,amount:report.columns.some(c=>c.label===key&&c.amount)}));
  const totals=report.totals.length?`<section style="padding:0 16px"><h3>Balances by currency${['general_ledger','partner_ledger'].includes(kind)?' and account / partner':''}</h3>${table(totalColumns,report.totals)}</section>`:'';
  const first=report.total?(report.page-1)*report.limit+1:0,last=Math.min(report.page*report.limit,report.total);
  const pager=`<div class="calendar-controls"><span>${first}–${last} / ${report.total} lines</span><button data-action="financial-report-previous" ${report.page<=1?'disabled':''}>Previous</button><button data-action="financial-report-next" ${last>=report.total?'disabled':''}>Next</button></div>`;
  const graph=kind==='invoice_analysis'?invoiceChartControls(ctx.invoiceView || 'Graph',ctx.invoiceChart || 'Bar'):'';
  const chart=graph&&ctx.invoiceView!=='Pivot'?invoiceChartMarkup(report,ctx.invoiceChart || 'Bar'):'';
  return controls+graph+`<section style="padding:0 16px"><p class="muted">${esc(report.basis)}</p>${warnings}</section>`+chart+totals+pager+table(report.columns,report.rows,{details:['trial_balance','balance_sheet','profit_loss'].includes(kind)})+pager;
}

async function run(ctx) {
  ctx.reportLoading=true;ctx.reportError='';ctx.render();
  try {ctx.report=await loadFinancialReport(ctx);}
  catch(error){ctx.report=null;ctx.reportError=error.message;}
  finally{ctx.reportLoading=false;ctx.render();}
}

export async function financialReportAction(name,element,ctx) {
  if(!name.startsWith('financial-report-'))return false;
  if(name==='financial-report-open'){ctx.navigate(element.dataset.model,element.dataset.id);return true;}
  const custom=!!accountingReportSpecs[kindFor(ctx)],print=name==='financial-report-print';
  if(print&&!custom){window.print();return true;}
  if(name==='financial-report-account'){
    ctx.reportFilters={...filtersFor(ctx),account:element.dataset.account,currency:element.dataset.currency};ctx.reportPage=1;
    ctx.navigate('report_general_ledger');return true;
  }
  if(name==='financial-report-run' || name==='financial-report-reset' || print) {
    const values=name==='financial-report-reset'?{}:Object.fromEntries([...element.closest('[data-report-filters]').querySelectorAll('[data-report-field]')].map(input=>[input.dataset.reportField,input.type==='checkbox'&&!input.checked?'':input.value]));
    if(custom){ctx.accountingReportFilters ||= {};ctx.accountingReportFilters[ctx.model]=values;}
    else ctx.reportFilters=values;
    ctx.reportPage=1;
  }
  else if(name==='financial-report-previous')ctx.reportPage=Math.max(1,(ctx.report?.page || 1)-1);
  else if(name==='financial-report-next')ctx.reportPage=(ctx.report?.page || 1)+1;
  else return false;
  await run(ctx);
  if(print&&!ctx.reportError) {
    const paged=ctx.report;
    const full=await loadFinancialReport(ctx,'print');
    ctx.report={...full,page:1,limit:Math.max(1,full.total)};
    ctx.render();
    try { window.print(); }
    finally { ctx.report=paged;ctx.render(); }
  }
  return true;
}
