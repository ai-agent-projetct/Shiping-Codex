import { escape as h, money } from './logic.mjs';

const defaults={shipment:'Export',vessel:'',voyage:'',kind:'buy',tariffId:'',jobNumber:'',scope:'all'};
const labelForKind={buy:'Buy Tariff',sell:'Sell Tariff'};
const unique=items=>[...new Set(items)].sort();

export function renderChargeAssignment(ctx) {
  const filters={...defaults,...ctx.chargeFilters};
  const data=ctx.chargeOptions || {voyages:[],tariffs:[]};
  const results=ctx.chargePreview;
  function entry(name,label,options) {
    const id='assign-'+name;
    return `<div class="field"><label for="${id}">${h(label)}</label><select id="${id}" name="${name}" data-action="assignment-options">${options.map(([value,text])=>`<option value="${h(value)}" ${String(value)===String(filters[name])?'selected':''}>${h(text)}</option>`).join('')}</select></div>`;
  }
  const blank=['','Select…'];
  const vessels=data.voyages.filter(v=>v.shipment===filters.shipment);
  const voyages=vessels.filter(v=>v.vessel===filters.vessel).map(v=>v.voyage);
  const tariffs=data.tariffs.filter(t=>t.type===labelForKind[filters.kind]);
  const fields=[
    entry('shipment','Shipment Type',[['Export','Export'],['Import','Import']]),
    entry('kind','Tariff Type',Object.entries(labelForKind)),
    entry('vessel','Vessel',[blank,...unique(vessels.map(v=>v.vessel)).map(v=>[v,v])]),
    entry('voyage','Voyage Number',[blank,...unique(voyages).map(v=>[v,v])]),
    entry('tariffId','Charge Tariff',[blank,...tariffs.map(t=>[t.id,t.label+' · '+t.number])]),
    entry('scope','Tariff applied for',[['all','All matching jobs'],['specific','Selected jobs']])
  ];
  if(filters.scope==='specific')fields.push(`<div class="field"><label for="assign-job-number">Job number contains</label><input type="search" id="assign-job-number" name="jobNumber" value="${h(filters.jobNumber)}"></div>`);
  const prerequisites=[!vessels.length?'Create a job with a vessel and voyage for this shipment type.':'',!tariffs.length?'Approve a tariff of this type under Administration → Tariff.':''].filter(Boolean);
  const form=`<section class="coverage assignment-panel"><h2>Choose a voyage and tariff</h2><form data-assignment-filters><div class="field-grid">${fields.join('')}</div><p class="muted">Principal-specific allocation is pending. This wizard applies supported buy or sell rates directly to local jobs.</p>${prerequisites.map(msg=>`<p class="notice">${h(msg)}</p>`).join('')}<button class="primary" data-action="assignment-preview" type="button" ${ctx.chargeLoading?'disabled':''}>Get Jobs</button></form></section>`;
  if(ctx.chargeLoading)return form+'<p class="loading">Matching approved tariff rates…</p>';
  if(!results)return form;
  const supported=results.jobs.filter(job=>job.matches.length).length;
  const rows=results.jobs.map(job=>`<tr><td><input type="checkbox" name="job" aria-label="Select ${h(job.number)}" value="${job.id}" ${filters.scope==='all'&&job.matches.length?'checked':''} ${!job.matches.length || filters.scope==='all'?'disabled':''}></td><td><a href="#/${h('operations')}/${filters.shipment==='Import'?'import_jobs':'export_jobs'}/${job.id}">${h(job.number)}</a></td><td>${h(job.hbl)}</td><td>${h(job.date)}</td><td>${h(job.state)}</td><td><details><summary>${job.matches.length} rate(s)${job.excluded.length?` · ${job.excluded.length} excluded`:''}</summary>${job.matches.length?`<ul>${job.matches.map(rate=>`<li>${h(rate.charge)} · ${h(rate.measurement)}${rate.size?' · '+h(rate.size):''} · ${rate.quantity} × ${money(rate.rate)} ${h(rate.currency)}</li>`).join('')}</ul>`:''}${job.excluded.map(reason=>`<p class="muted">${h(reason)}</p>`).join('')}</details></td></tr>`).join('');
  return form+`<section class="coverage assignment-panel" data-assignment-results><h2>Jobs with matching rates</h2><p>${supported} of ${results.jobs.length} jobs have supported tariff rates.</p><div class="lines-wrap"><table class="record-table" aria-label="Charge assignment jobs"><thead><tr><th>Select</th><th>Job ID</th><th>House BL No</th><th>Shipment Date</th><th>State</th><th>Charges</th></tr></thead><tbody>${rows||'<tr><td colspan="6">No jobs match this vessel and voyage.</td></tr>'}</tbody></table></div><div class="line-tools"><button class="primary" data-action="assignment-review" ${supported?'':'disabled'}>Add Charges</button><button data-action="assignment-clear" type="button">Clear results</button></div></section>`;
}

function currentFilters(form) {
  const filters=Object.fromEntries(new FormData(form));
  return {...filters,tariffId:Number(filters.tariffId)};
}
export async function chargeAssignmentAction(name,element,ctx) {
  if(name==='assignment-options') {
    const next=currentFilters(element.form);
    if(element.name==='shipment'){next.vessel='';next.voyage='';}
    if(element.name==='vessel')next.voyage='';
    if(element.name==='kind')next.tariffId='';
    ctx.chargeFilters=next;ctx.chargePreview=null;ctx.render();return;
  }
  if(name==='assignment-clear') {
    ctx.chargePreview=null;ctx.render();return;
  }
  if(name==='assignment-preview') {
    const filters=currentFilters(element.form);
    ctx.chargeFilters=filters;ctx.chargePreview=null;
    if(!filters.vessel||!filters.voyage||!filters.tariffId)throw Error('Select a vessel, voyage and approved tariff.');
    ctx.chargeLoading=true;ctx.render();
    try {ctx.chargePreview=await ctx.api('/api/charge-assignment/preview','POST',filters);}
    finally {ctx.chargeLoading=false;ctx.render();}
    return;
  }
  if(name==='assignment-review') {
    const filters={...ctx.chargeFilters},preview=ctx.chargePreview;
    const form=document.querySelector('[data-assignment-filters]');
    if(currentFilters(form).jobNumber!==filters.jobNumber)throw Error('Get jobs again after editing the job number filter.');
    const checked=new Set([...element.closest('[data-assignment-results]').querySelectorAll('input[name="job"]:checked')].map(input=>Number(input.value)));
    const targets=preview.jobs.filter(job=>checked.has(job.id)&&job.matches.length);
    if(!targets.length)throw Error('Select at least one eligible job.');
    const jobs=targets.map(job=>({id:job.id,version:job.version,rates:job.matches.map(rate=>rate.key)}));
    const count=jobs.reduce((total,job)=>total+job.rates.length,0);
    ctx.modal('Apply tariff to jobs',`<p>Apply ${count} ${h(labelForKind[filters.kind].toLowerCase())} rate(s) to ${jobs.length} job(s)? Previously applied rates from the same charge group are updated. Manual charge lines are kept.</p>`,async()=>{
      const result=await ctx.api('/api/charge-assignment/apply','POST',{...filters,tariffVersion:preview.tariffVersion,jobs});
      ctx.chargePreview=null;ctx.render();
      ctx.notify(result.changed?`Updated charges on ${result.changed} job(s).`:'The selected rates were already applied.');
    },'Apply rates');
  }
}
