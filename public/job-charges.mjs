import { escape as h, money } from './logic.mjs';
import { jobChargeSides } from './job-charge-spec.mjs';

export const jobChargeApiPath=(model,id,side)=>`/api/job-charges/${model}/${id}/${side}`;
const action=(name,label,attrs='')=>`<button type="button" data-action="job-charge-${name}" ${attrs}>${label}</button>`;
const required=new Set(['Charge Details','Charge Description','Customer','Vendor','Measurement Basis','No of Units','Currency','Rate per Unit']);
const readOnly=new Set(['Container Type','Currency','Exchange Rate','Amount','Amount(Home Currency)','Due Amount','Status']);
const monetary=new Set(['Margin per Unit','Rate per Unit','Amount','Amount(Home Currency)','Due Amount']);
const paymentTerms={PPX:'PPX (Prepaid)',CCX:'CCX (Collect)'};
const recordNames=(ctx,model)=>Array.from(new Set((ctx.refs?.[model] || []).map(record=>record.values.Name || record.values['Product Name'] || record.number)));

export function jobChargeControls(ctx, home, recordUrl) {
  const {title}=jobChargeSides[ctx.chargeSide];
  const {editable}=ctx.jobChargeSheet;
  const label=`<a href="${home}">${h(ctx.def.title)}</a> / <a href="${recordUrl}">${h(ctx.record.number)}</a> / ${title}`;
  let actions='';
  if (editable) actions=ctx.jobChargeDraft
    ? action('save','Save','class="primary"')+action('discard','Discard')
    : action('new','Create','class="primary"')+action('tariff','Fetch Tariff');
  return {title:label,actions};
}

function chargeInput(field,value) {
  if (field==='PP/CC') return `<select name="PP/CC" aria-label="PP/CC"><option></option>${Object.entries(paymentTerms).map(([key,label])=>`<option value="${key}" ${value===key?'selected':''}>${label}</option>`).join('')}</select>`;
  const datalist={'Charge Details':'job-charge-details',Customer:'job-charge-parties',Vendor:'job-charge-parties','Measurement Basis':'job-charge-bases'}[field];
  const inputMode=monetary.has(field)||field==='No of Units'?' inputmode="decimal"':'';
  return `<input name="${h(field)}" aria-label="${h(field)}" value="${h(value)}" ${datalist?`list="${datalist}"`:''}${inputMode} ${required.has(field)?'required':''} ${field==='Currency'?'readonly':''}>`;
}

export function renderJobCharges(ctx) {
  const spec=jobChargeSides[ctx.chargeSide], {rows}=ctx.jobChargeSheet, draft=ctx.jobChargeDraft;
  const fields=['Charge Details','Charge Description',spec.party,'PP/CC','Measurement Basis','Container Type',
    'Margin per Unit','No of Units','Currency','Rate per Unit','Exchange Rate','Amount','Amount(Home Currency)','Due Amount','Status'];
  const display=(field,value)=>h(value==='' || value==null ? '' : monetary.has(field)?money(value):field==='PP/CC'?(paymentTerms[value] || value):value);
  const dataRow=({index,values})=>`<tr>${fields.map(field=>{
    const label=display(field,values[field]);
    return `<td>${field==='Charge Details' && ctx.jobChargeSheet.editable && !draft
      ? action('edit',label||'Edit charge',`class="link" data-index="${index}"`) : label}</td>`;
  }).join('')}</tr>`;
  const draftRow=draft && `<tr>${fields.map(field=>`<td>${!readOnly.has(field) || field==='Currency' ? chargeInput(field,draft.values[field]) : display(field,draft.values[field])}</td>`).join('')}</tr>`;
  const datalist=(id,values)=>`<datalist id="${id}">${values.map(value=>`<option value="${h(value)}"></option>`).join('')}</datalist>`;
  const rowsHtml=rows.map(row=>draft?.index===row.index?draftRow:dataRow(row)).join('')+(draft?.index===null?draftRow:'');
  return `<form data-job-charge-editor><table class="record-table job-charge-table" aria-label="${spec.title}"><thead><tr>${fields.map(field=>`<th scope="col">${h(field)}</th>`).join('')}</tr></thead>
    <tbody>${rowsHtml || `<tr><td colspan="${fields.length}">No records available!</td></tr>`}</tbody></table>
    ${datalist('job-charge-details',recordNames(ctx,'charge_master'))}${datalist('job-charge-parties',recordNames(ctx,spec.party==='Vendor'?'vendors':'contacts'))}
    ${datalist('job-charge-bases',ctx.catalog.choices?.['Measurement Basis'] || ['Per Shipment','Per Container'])}</form>`;
}

export async function jobChargeAction(name,element,ctx) {
  const sheet=ctx.jobChargeSheet;
  const path=jobChargeApiPath(ctx.model,ctx.record.id,ctx.chargeSide);
  if (name==='job-charge-new' || name==='job-charge-edit') {
    const existing=name==='job-charge-edit' ? sheet.rows.find(row=>row.index===Number(element.dataset.index)) : null;
    if (name==='job-charge-edit' && !existing) throw Error('This charge is no longer on the list.');
    ctx.jobChargeDraft=existing ? structuredClone(existing) : {index:null,values:{...sheet.defaults}};
    ctx.render();
    document.querySelector('[data-job-charge-editor] input')?.focus();
    return;
  }
  if (name==='job-charge-discard') {
    ctx.jobChargeDraft=null;
    ctx.render();
    return;
  }
  if (name==='job-charge-save') {
    const form=document.querySelector('[data-job-charge-editor]');
    if (!ctx.jobChargeDraft || !form.reportValidity()) return false;
    const fields=Object.fromEntries(new FormData(form));
    const updated=await ctx.api(path,'PUT',{index:ctx.jobChargeDraft.index,version:ctx.record.version,fields});
    Object.assign(ctx,{jobChargeSheet:updated,record:updated.record,jobChargeDraft:null});
    ctx.render();
    ctx.notify('Charge saved.');
    return true;
  }
  if (name==='job-charge-tariff') {
    const preview=await ctx.api(path+'/tariff');
    const rows=preview.matches.map(rate=>`<tr><td><input type="checkbox" name="rate" value="${h(rate.key)}" aria-label="Select ${h(rate.charge)} from ${h(rate.tariffName)}"></td>
      <td>${h(rate.tariffName)}</td><td>${h(rate.charge)}</td><td>${h(rate.measurement)}</td><td>${h(rate.size)}</td><td>${h(rate.quantity)}</td><td>${money(rate.rate)} ${h(rate.currency)}</td></tr>`).join('');
    const excluded=preview.excluded.length ? `<details><summary>Excluded rates</summary><ul>${preview.excluded.slice(0,30).map(rate=>`<li>${h(rate.tariffNumber)}: ${h(rate.reason)}</li>`).join('')}</ul></details>` : '';
    const results=rows ? `<div class="lines-wrap"><table class="lines"><thead><tr><th>Select</th><th>Tariff</th><th>Charge</th><th>Basis</th><th>Container Type</th><th>Units</th><th>Rate</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p>No approved rates match this job.</p>';
    ctx.modal('Fetch Tariff',results+excluded,rows ? async form=>{
      if (jobChargeApiPath(ctx.model,ctx.record?.id,ctx.chargeSide)!==path) throw Error('The active job changed.');
      const selection=new FormData(form).getAll('rate');
      if (!selection.length) throw Error('Select a tariff rate.');
      const updated=await ctx.api(path+'/tariff','PUT',{version:preview.version,selection});
      Object.assign(ctx,{jobChargeSheet:updated,record:updated.record});
      ctx.render();
      ctx.notify('Tariff charges added.');
    } : null,'Apply selected');
  }
}
