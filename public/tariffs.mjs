import { escape as esc, money } from './logic.mjs';

const rowColumns=['Size Type','Commodity','Empty Container','Is HAZ','Commission','Commission Based On','Commission Amount/Percentage','Rate'];
const value=raw=>String(raw ?? '');
const rows=ctx=>(ctx.edit ? ctx.draft : ctx.record?.values)?.lines?.Charges || [];
const refs=(ctx,model)=>Array.isArray(ctx.refs?.[model]) ? ctx.refs[model] : ctx.refs?.[model]?.records || [];
const localNotice='<p class="notice">Local supported measurements: Per Shipment and Per Container. A Normal shipment charge uses one unqualified rate row. Container rates match size, commodity and empty/HAZ flags. Slab thresholds, commission, transhipment and currency conversion are not implemented; configured unsupported rates are excluded from matching.</p>';

export function renderTariffTable(ctx,definition,heading=true) {
  const editable=ctx.edit && !ctx.record?.archived;
  return `<section>${heading ? '<h2 class="section-title">Charges</h2>' : ''}${localNotice}${editable ? '<div class="line-tools"><button type="button" data-action="tariff-add">Add a line</button></div>' : ''}<div class="lines-wrap"><table class="lines" aria-label="Tariff charges"><thead><tr><th>Charges</th><th>Tariff Base</th><th>Measurement Type</th><th>Rate rows</th>${editable ? '<th>Actions</th>' : ''}</tr></thead><tbody>${rows(ctx).map((row,index)=>`<tr><td><button type="button" class="link" data-action="tariff-edit" data-row="${index}">${esc(row.Charges)}</button></td><td>${esc(row['Tariff Base'])}</td><td>${esc(row['Measurement Type'])}</td><td>${row.Slabs?.length || 0}</td>${editable ? `<td><button type="button" data-action="tariff-remove" data-row="${index}" aria-label="Remove tariff line ${index+1}">Remove</button></td>` : ''}</tr>`).join('')}${!rows(ctx).length ? '<tr><td colspan="5" class="muted">No tariff charge lines.</td></tr>' : ''}</tbody></table></div></section>`;
}
function rateInput(field,raw,index,editable) {
  if(!editable)return esc(value(raw));
  const attrs=`data-rate-row="${index}" data-rate-field="${esc(field)}" aria-label="${esc(field)} row ${index+1}"`;
  if(['Empty Container','Is HAZ'].includes(field))return `<input type="checkbox" ${attrs} ${raw===true ? 'checked' : ''}>`;
  const numeric=['Rate','Commission Amount/Percentage'].includes(field);
  return `<input type="${numeric ? 'number' : 'text'}" ${attrs} value="${esc(value(raw))}" ${numeric ? 'min="0" step="any"' : ''} ${field==='Size Type' ? 'list="tariff-sizes"' : field==='Commodity' ? 'list="tariff-commodities"' : ''}>`;
}
function captureEditor(form,line) {
  for(const field of ['Charges','Measurement Type','Tariff Base'])line[field]=form.elements.namedItem(field)?.value || '';
  for(const element of form.querySelectorAll('[data-rate-field]')) {
    const row=line.Slabs[Number(element.dataset.rateRow)];if(row)row[element.dataset.rateField]=element.type==='checkbox' ? element.checked : element.value;
  }
}
function validateLine(line) {
  for(const field of ['Charges','Measurement Type','Tariff Base'])if(!value(line[field]).trim())throw Error(`${field} is required.`);
  for(const row of line.Slabs) {
    if(!/^\d+(?:\.\d{1,6})?$/.test(value(row.Rate)) || Number(row.Rate)>1e9)throw Error('Rates must be non-negative numbers (up to six decimals).');
  }
}
function openEditor(ctx,index=null,line=null) {
  const editable=ctx.edit && !ctx.record?.archived, existing=rows(ctx)[index];
  if(index!==null && !existing)throw Error('This tariff line is no longer available.');
  if(!editable && index===null)throw Error('Choose Edit before adding a tariff line.');
  line ||= structuredClone(existing || {Charges:'','Measurement Type':'Per Shipment','Tariff Base':'Normal',Slabs:[]});line.Slabs ||= [];
  const field=(name,options)=>{
    if(options && line[name] && !options.includes(line[name]))options=[...options,line[name]];
    return `<div class="field"><label>${esc(name)} *</label>${editable ? options ? `<select name="${esc(name)}" aria-label="${esc(name)}" required>${options.map(option=>`<option ${line[name]===option ? 'selected' : ''}>${esc(option)}</option>`).join('')}</select>` : `<input name="${esc(name)}" aria-label="${esc(name)}" value="${esc(line[name])}" required list="tariff-charges">` : `<div class="field-value">${esc(line[name])}</div>`}</div>`;
  };
  const charges=refs(ctx,'charge_master').map(row=>row.values.Name || row.values['Charge Name'] || row.number);
  const sizes=ctx.catalog.choices?.['Size Type'] || ctx.catalog.choices?.['Container Type'] || [];
  const commodities=refs(ctx,'commodity').map(row=>row.values.Name || row.values.Commodity || row.number);
  const html=`<div class="field-grid">${field('Charges')}${field('Measurement Type',['Per Shipment','Per Container'])}${field('Tariff Base',['Normal','Slab'])}</div><h3>Slabs</h3>${localNotice}<div class="lines-wrap"><table class="lines" aria-label="Tariff rate rows"><thead><tr>${rowColumns.map(name=>`<th>${esc(name)}</th>`).join('')}${editable ? '<th>Actions</th>' : ''}</tr></thead><tbody>${line.Slabs.map((row,i)=>`<tr>${rowColumns.map(name=>`<td>${rateInput(name,row[name],i,editable)}</td>`).join('')}${editable ? `<td><button type="button" data-rate-remove="${i}" aria-label="Remove rate row ${i+1}">Remove</button></td>` : ''}</tr>`).join('')}</tbody></table></div>${editable ? '<button type="button" class="add-line" data-rate-add>Add a line</button>' : ''}<datalist id="tariff-charges">${charges.map(name=>`<option value="${esc(name)}"></option>`).join('')}</datalist><datalist id="tariff-sizes">${sizes.map(name=>`<option value="${esc(name)}"></option>`).join('')}</datalist><datalist id="tariff-commodities">${commodities.map(name=>`<option value="${esc(name)}"></option>`).join('')}</datalist>`;
  const commit=form=>{
    if(!ctx.edit || ctx.record?.archived)throw Error('This tariff is read-only.');captureEditor(form,line);validateLine(line);
    ctx.draft.lines ||= {};ctx.draft.lines.Charges ||= [];
    if(index===null){if(ctx.draft.lines.Charges.length>=500)throw Error('At most 500 tariff charge lines are allowed.');ctx.draft.lines.Charges.push(structuredClone(line));}else ctx.draft.lines.Charges[index]=structuredClone(line);
    ctx.render();
  };
  ctx.modal(index===null ? 'Create Tariff Line' : 'Tariff Line',html,editable ? async form=>commit(form) : null,'Save & Close');
  if(!editable || typeof document==='undefined')return;
  const form=document.querySelector('#dialog form');if(!form)return;
  const alert=error=>{const box=form.querySelector('[role=alert]');box.textContent=error.message;box.hidden=false;};
  form.querySelector('[data-rate-add]').onclick=()=>{captureEditor(form,line);if(line.Slabs.length>=1000)return alert(Error('At most 1000 rate rows are allowed.'));line.Slabs.push({Rate:0,'Empty Container':false,'Is HAZ':false,'Commission Amount/Percentage':0});openEditor(ctx,index,line);};
  form.querySelectorAll('[data-rate-remove]').forEach(button=>button.onclick=()=>{captureEditor(form,line);line.Slabs.splice(Number(button.dataset.rateRemove),1);openEditor(ctx,index,line);});
  const footer=form.querySelector('footer'),discard=footer.querySelector('[data-close]');if(discard)discard.textContent='Discard';
  const saveNew=document.createElement('button');saveNew.type='button';saveNew.textContent='Save & New';saveNew.onclick=()=>{try{if(!form.reportValidity())return;commit(form);openEditor(ctx);}catch(error){alert(error);}};footer.insertBefore(saveNew,discard || null);
}

async function fetchRates(ctx,kind) {
  if(ctx.model!=='bookings' || !ctx.edit)throw Error('Choose Edit before fetching rates into a booking draft.');
  const recordId=ctx.record?.id;
  const result=await ctx.api('/api/tariffs/match','POST',{kind,values:ctx.draft});
  const html=`<p>Matching Approved local ${kind==='buy' ? 'buy' : 'sell'} rates for ${esc(result.date)} in ${esc(result.currency)}. Choose one rate per charge/container group. Existing fetched rates on this side are replaced only when selected again; manual rows are retained.</p>${result.matches.length ? `<div class="lines-wrap"><table class="lines"><thead><tr><th>Select</th><th>Tariff</th><th>Charge</th><th>Basis</th><th>Size / Commodity</th><th>Units</th><th>Rate</th></tr></thead><tbody>${result.matches.map(rate=>`<tr><td><input type="checkbox" name="rate" value="${esc(rate.key)}" aria-label="Select ${esc(rate.tariffName)} ${esc(rate.charge)} ${esc(rate.size || '')}"></td><td>${esc(rate.tariffName)}</td><td>${esc(rate.charge)}</td><td>${esc(rate.measurement)}</td><td>${esc([rate.size,rate.commodity].filter(Boolean).join(' / '))}${rate.haz ? ' HAZ' : ''}${rate.empty ? ' Empty' : ''}</td><td>${rate.quantity}</td><td>${money(rate.rate)} ${esc(rate.currency)}</td></tr>`).join('')}</tbody></table></div>` : '<p>No supported rates match this booking.</p>'}${result.excluded.length ? `<details><summary>${result.excluded.length} excluded rate checks</summary><ul>${result.excluded.slice(0,30).map(item=>`<li>${esc(item.tariffNumber)}: ${esc(item.reason)}</li>`).join('')}</ul>${result.excluded.length>30 ? '<p>Additional exclusions omitted.</p>' : ''}</details>` : ''}`;
  ctx.modal(kind==='buy' ? 'Fetch Buy Tariff' : 'Fetch Sell Tariff',html,result.matches.length ? async form=>{
    if(ctx.model!=='bookings' || !ctx.edit || ctx.record?.id!==recordId)throw Error('The active draft changed. Fetch rates again.');
    const selection=[...form.querySelectorAll('input[name="rate"]:checked')].map(input=>input.value);if(!selection.length)throw Error('Select at least one rate.');
    const applied=await ctx.api('/api/tariffs/apply','POST',{kind,values:ctx.draft,selection});ctx.draft=applied.values;ctx.render();ctx.notify('Selected rates copied into the draft. Save the booking to keep them.');
  } : null,'Apply selected');
}
export async function tariffAction(action,element,ctx) {
  if(!action.startsWith('tariff-'))return false;
  if(action==='tariff-buy' || action==='tariff-sell'){await fetchRates(ctx,action==='tariff-buy' ? 'buy' : 'sell');return true;}
  if(action==='tariff-edit'){openEditor(ctx,Number(element.dataset.row));return true;}
  if(!ctx.edit || ctx.record?.archived)throw Error('Choose Edit before changing a tariff.');
  if(action==='tariff-add'){openEditor(ctx);return true;}
  if(action==='tariff-remove'){ctx.draft.lines.Charges.splice(Number(element.dataset.row),1);ctx.render();return true;}
  return false;
}
