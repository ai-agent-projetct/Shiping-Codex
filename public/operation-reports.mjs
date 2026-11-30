import { escape as esc, money } from './logic.mjs';

const kinds={operation_freight_manifest_report:'freight_manifest',operation_operation_report:'operation',operation_principal_soa_report:'principal_soa',operation_container_maintainance_report:'container_maintainance',booking_reporting:'cro',repair_jobs:'repair_jobs',container_lines:'container_lines'};
const titles={freight_manifest:'Freight Manifest Report',operation:'Operation Report',principal_soa:'Principal SOA Report',container_maintainance:'Container Maintainance Report',cro:'CRO Reports',repair_jobs:'Repair Jobs',container_lines:'Container lines'};
const defaults={freight_manifest:{reportType:'Freight Manifest 4C'},operation:{reportType:'Job List',ownership:'ALL',basedOn:'Job Date'},principal_soa:{basedOn:'Job Date'},cro:{reportType:'Operations : CRO Report',basedOn:'Booking Date'}};
const operationTypes=['Vessel List','Container List','Loading List','Job List','Job Statistics','DO Status','Agreed Diff Report'];
const months=['January','Febuary','March','April','May','June','July','August','September','October','November','December'];
export const isOperationReportModel=model=>Object.hasOwn(kinds,model);
const filtersFor=ctx=>ctx.model==='repair_jobs' ? {search:ctx.query || '',field:ctx.searchField || '',contains:ctx.contains || ''}
  : {...defaults[kinds[ctx.model]],...(ctx.operationFilters?.[ctx.model]||{})};

export async function loadOperationReport(ctx){
  return ctx.api(`/api/operation-reports/${kinds[ctx.model]}?${new URLSearchParams({...filtersFor(ctx),page:(ctx.model==='repair_jobs'?ctx.page:ctx.operationPage)||1,limit:80})}`);
}

export function renderRepairJobToolbar(ctx,{button,dropdown,icon}) {
  const report=ctx.report?.kind==='repair_jobs'?ctx.report:null;
  const search=`<form class="searchbox" role="search" id="search">${ctx.searchField?`<span class="search-chip">${esc(ctx.searchField)} contains ${esc(ctx.contains)}</span>`:''}<input type="search" name="query" aria-label="Search for records" placeholder="Search..." value="${esc(ctx.query)}"><button aria-label="Search">${icon('f002')}</button></form>`;
  const filters=dropdown(icon('f0b0')+' Filters',button('filter','All records','data-value=""')+button('custom-filter','Add Custom Filter'));
  const groups=dropdown(icon('f03a')+' Group By',['','Repair Request','Activity','Vendor','Status'].map(field=>button('group',`${ctx.group===field?'✓ ':''}${field || 'None'}`,`data-value="${field}"`)).join(''));
  const favorites=dropdown(icon('f005')+' Favorites',button('save-search','Save current search')+button('load-search','Load saved search'));
  const query=new URLSearchParams({...filtersFor(ctx),format:'csv'});
  const exportMenu=dropdown(icon('f1de'),`<a href="/api/operation-reports/repair_jobs?${esc(query)}">Download CSV</a>`,'','List options');
  const first=report?.total?(report.page-1)*report.limit+1:0,last=report?Math.min(report.page*report.limit,report.total):0;
  const pager=report?.total?`<div class="pager"><span>${first}-${last} / ${report.total}</span>${button('previous',icon('f053'),`aria-label="Previous page" ${report.page<=1?'disabled':''}`)}${button('next',icon('f054'),`aria-label="Next page" ${last>=report.total?'disabled':''}`)}</div>`:'';
  return {search,searchActions:filters+groups+favorites+exportMenu+pager};
}

function field(key,label,value,{type='text',options,choices=[],required=false}={}){
  const id='operation-'+key;
  const attrs=`id="${id}" data-operation-field="${key}" aria-label="${esc(label)}" ${required?'required':''}`;
  let input;
  if(options)input=`<select ${attrs}>${options.map(option=>`<option value="${esc(option)}" ${String(value)===String(option)?'selected':''}>${esc(option)}</option>`).join('')}</select>`;
  else if(type==='checkbox')input=`<input type="checkbox" ${attrs} ${value==='true'||value===true?'checked':''}>`;
  else input=`<input type="${type}" ${attrs} value="${esc(value||'')}" ${choices.length?`list="${id}-choices"`:''}>${choices.length?`<datalist id="${id}-choices">${choices.map(v=>`<option value="${esc(v)}"></option>`).join('')}</datalist>`:''}`;
  return `<div class="field"><label for="${id}">${esc(label)}${required?' *':''}</label>${input}</div>`;
}
function controls(ctx,report){
  const kind=kinds[ctx.model],f=filtersFor(ctx),o=report?.options||{},frow=(key,label,extra={})=>field(key,label,f[key],{choices:o[label]||[],...extra});
  let fields=[];
  if(kind==='freight_manifest')fields=[frow('shipmentType','Shipment Type'),frow('from','From',{type:'date',required:true}),frow('vessel','Vessel'),frow('portOfDischarge','Port of Discharge'),frow('overseasAgent','Overseas Agent'),frow('shippingLine','Shipping Line'),frow('reportType','Report Type',{options:['Freight Manifest 4C','Freight Summary','Freight Recapitulation']}),frow('sailingDate','Sailing Date',{type:'date',required:true}),frow('transportMode','Transport Mode'),frow('to','To',{type:'date',required:true}),frow('voyageNumber','Voyage Number'),frow('portOfLoading','Port of Loading'),frow('principal','Principal'),frow('jobType','Job Type'),frow('serviceJobs','Service Jobs')];
  if(kind==='operation')fields=[frow('reportType','Operation Report',{options:operationTypes,required:true}),frow('shipmentType','Shipment Type'),frow('principal','Principal'),frow('ownership','Container Ownership',{options:['SOC','COC','ALL'],required:true}),frow('salesTeam','Sales Team'),frow('from','Date Interval — From',{type:'date'}),frow('to','Date Interval — To',{type:'date'}),frow('basedOn','Based On',{options:['Job Date','Sailing Date / Arrival date']})];
  if(kind==='principal_soa')fields=[frow('month','Month',{options:['',...months]}),frow('year','Year',{options:['','2022','2023','2024','2025','2026','2027']}),frow('from','Date Interval — From',{type:'date'}),frow('to','Date Interval — To',{type:'date'}),frow('basedOn','Based On',{options:['Job Date','Sailing Date / Arrival date'],required:true}),frow('doIssue','DO Issue Report',{type:'checkbox'}),frow('detention','Detention Report',{type:'checkbox'}),frow('principal','Principal')];
  if(kind==='cro')fields=[
    frow('reportType','Report Type',{options:['Operations : CRO Report','CRO - Customer Wise'],required:true}),
    frow('basedOn','Based On',{options:['Booking Date','Sailing Date'],required:true}),
    frow('from','Date Interval — From',{type:'date'}),frow('to','Date Interval — To',{type:'date'}),
    frow('vessel','Vessel'),frow('voyageNumber','Voyage Number'),frow('commodity','Commodity'),frow('shipper','Shipper'),frow('clearingAgent','Clearing Agent')
  ];
  if(kind==='container_lines')fields=[frow('search','Search records')];
  const containerCreate=kind==='container_lines'?'<button type="button" data-action="operation-report-add-container">Create</button>':'';
  const query=new URLSearchParams({...f,format:'csv'});
  return `<section data-operation-filters class="coverage" style="max-width:none;margin:16px"><h2>${esc(titles[kind])}</h2><div class="field-grid">${fields.join('')}</div>${kind==='freight_manifest'?'<p class="muted">For this local report, From/To filter Job Date and Sailing Date matches the stored sailing date. Service Jobs accepts comma-separated local job numbers.</p>':''}<div class="line-tools"><button class="primary" data-action="operation-report-run" ${ctx.operationLoading?'disabled':''}>${['container_lines','repair_jobs'].includes(kind)?'Search':'Run local report'}</button><button data-action="operation-report-clear">Clear filters</button>${containerCreate}${report?.implemented?`<a class="export-btn" href="/api/operation-reports/${kind}?${query}">Download local CSV</a>`:''}<button data-action="operation-report-close">Close</button></div></section>`;
}

export function renderOperationReport(ctx){
  const kind=kinds[ctx.model],report=ctx.report?.kind===kind?ctx.report:null;
  const repair=kind==='repair_jobs';
  const header=repair?'':controls(ctx,report);
  if(ctx.operationLoading)return header+'<p class="loading">Preparing local report…</p>';
  if(ctx.operationError)return header+`<p class="error" role="alert">${esc(ctx.operationError)}</p>`;
  if(!report)return header+'<p class="notice" style="margin:16px">Run the report to inspect local records. Source report documents and live integrations are not connected.</p>';
  const notes=`<section style="padding:0 16px"><p class="muted">${esc(report.basis)}</p>${report.warnings.map(w=>`<p class="notice">${esc(w)}</p>`).join('')}${report.unmetInputs.map(w=>`<p class="notice"><strong>Unavailable inputs:</strong> ${esc(w)}</p>`).join('')}</section>`;
  if(!report.implemented)return header+notes;
  const first=report.total?(report.page-1)*report.limit+1:0,last=Math.min(report.page*report.limit,report.total),pager=`<div class="calendar-controls"><span>${first}–${last} / ${report.total}</span><button data-action="operation-report-previous" ${report.page<=1?'disabled':''}>Previous</button><button data-action="operation-report-next" ${last>=report.total?'disabled':''}>Next</button></div>`;
  const table=rows=>`<table class="record-table"><thead><tr>${report.columns.map(c=>`<th scope="col">${esc(c.label)}</th>`).join('')}<th scope="col">Record</th></tr></thead><tbody>${rows.map(row=>`<tr>${report.columns.map(c=>`<td>${c.key.startsWith('Total Amount')&&row[c.key]!==''&&row[c.key]!=null?esc(money(row[c.key])):esc(row[c.key])}</td>`).join('')}<td>${row.recordId?`<a href="#" data-action="operation-report-open" data-model="${esc(row.model)}" data-id="${row.recordId}">Open record</a>`:''}</td></tr>`).join('')}${!rows.length?`<tr><td colspan="${report.columns.length+1}" class="muted">No local records match these filters.</td></tr>`:''}</tbody></table>`;
  if(!repair)return header+notes+pager+table(report.rows)+pager;
  if(!report.rows.length)return '<div class="empty"><h2>No records available!</h2></div>';
  if(!ctx.group)return table(report.rows);
  const groups=Map.groupBy(report.rows,row=>String(row[ctx.group] || 'Undefined'));
  return [...groups].map(([label,rows])=>`<details class="report-group" open><summary>${esc(label)} (${rows.length})</summary>${table(rows)}</details>`).join('');
}

async function run(ctx){ctx.operationLoading=true;ctx.operationError='';ctx.render();try{ctx.report=await loadOperationReport(ctx);}catch(error){ctx.report=null;ctx.operationError=error.message;}finally{ctx.operationLoading=false;ctx.render();}}
export async function operationReportAction(name,element,ctx){
  if(!name.startsWith('operation-report-'))return false;
  if(name==='operation-report-open'){ctx.navigate(element.dataset.model,element.dataset.id);return true;}
  if(name==='operation-report-close'){ctx.navigate(ctx.model==='repair_jobs'?'repairs':kinds[ctx.model]==='cro'?'bookings':'export_jobs');return true;}
  if(name==='operation-report-add-container'&&ctx.model==='container_lines'){
    const jobs=ctx.report?.options?.jobs || [],containers=ctx.report?.options?.containers || [];
    if(!jobs.length||!containers.length)throw Error('Create an active container and add a Principal to a service job before creating a line.');
    const options=(items,key,label)=>items.map(item=>`<option value="${esc(key(item))}">${esc(label(item))}</option>`).join('');
    const form=`<label for="line-job">Service Job</label><select id="line-job" name="job" required><option value="">Select a job</option>${options(jobs,job=>job.id,job=>job.number)}</select>
      <label for="line-container">Container</label><select id="line-container" name="container" required><option value="">Select a container</option>${options([...new Set(containers)],x=>x,x=>x)}</select>`;
    ctx.modal('Create Container Line',form,async fields=>{
      const input=new FormData(fields);
      const job=jobs.find(item=>item.id===Number(input.get('job')));
      if(!job)throw Error('Choose a job.');
      await ctx.api('/api/container-lines','POST',{id:job.id,model:job.model,version:job.version,container:input.get('container')});
      await run(ctx);
      ctx.notify('Container added to '+job.number);
    },'Save');
    return true;
  }
  if(name==='operation-report-run'){
    const inputs=[...element.closest('[data-operation-filters]').querySelectorAll('[data-operation-field]')];
    for(const input of inputs)if(input.required&&!input.value)throw Error(`${input.getAttribute('aria-label')} is required.`);
    ctx.operationFilters ||= {};ctx.operationFilters[ctx.model]=Object.fromEntries(inputs.map(input=>[input.dataset.operationField,input.type==='checkbox'?String(input.checked):input.value]));ctx.operationPage=1;
  }else if(name==='operation-report-clear'){ctx.operationFilters ||= {};ctx.operationFilters[ctx.model]={};ctx.operationPage=1;}
  else if(name==='operation-report-previous')ctx.operationPage=Math.max(1,(ctx.report?.page||1)-1);
  else if(name==='operation-report-next')ctx.operationPage=(ctx.report?.page||1)+1;
  else return false;
  await run(ctx);return true;
}
