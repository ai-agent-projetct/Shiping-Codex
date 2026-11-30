import { escape as html, money } from './logic.mjs';

const jobModels = ['export_jobs','import_jobs'];
export const releaseNumber = record => record.values['CRO No'] || `CRO-${record.number}`;
export const billNumber = record => record.values['House BL No'] || `HBL-${record.number}`;

export function documentChoices(record) {
  if (!record) return [];
  if (record.model==='bookings') {
    const choices=[['booking','Booking confirmation']];
    if (record.values['CRO No'] || ['CRO Generated','To Approve','Approved','Editing Approved Job'].includes(record.state)) choices.push(['cro','Container release order']);
    return choices;
  }
  if (jobModels.includes(record.model)) return [['hbl','House bill of lading'],['summary','Freight summary']];
  if (record.model==='manifest') return [['manifest','Freight manifest']];
  return [];
}

function fields(pairs) {
  return `<dl class="shipping-fields">${pairs.filter(([,value])=>value!=null && value!=='').map(([key,value])=>`<div><dt>${html(key)}</dt><dd>${html(value)}</dd></div>`).join('')}</dl>`;
}
function table(title,columns,rows) {
  if(!rows.length)return '';
  return `<section><h3>${html(title)}</h3><table><thead><tr>${columns.map(c=>`<th scope="col">${html(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${columns.map(c=>`<td>${html(row[c])}</td>`).join('')}</tr>`).join('')}</tbody></table></section>`;
}

export function renderShippingDocument(record, kind, manifestData) {
  const option=documentChoices(record).find(([key])=>key===kind);
  if(!option)throw Error('This document is not available for the selected record.');
  const v=record.values, lines=v.lines || {}, booking=record.model==='bookings';
  const vessel=lines['Vessel Details']?.[0] || {};
  const general=[
    ['Record',record.number],['Status',record.state],['Date',v['Job Date']||v.Date||v['Arrival Date']],
    ['Company',v.Company],['Customer',v.Customer],['Carrier',v['Shipping Line']||v['Shipping Line/Agent']||vessel.Carrier],
    ['Vessel',v.Vessel||vessel.Vessel],['Voyage',v['Voyage No']||v['Voyage #']||vessel['Voyage Number']],
    ['Port of loading',v['Port Of Loading']||v['Origin Port']],['Port of discharge',v['Port Of Discharge']||v['Destination Port']],
    ['Incoterms',v.Incoterms]
  ];
  const containers=(lines[booking?'Container Details':'Container Detail'] || []).map(row=>({
    Container:booking?row['Container Number']:row.Container,
    Size:booking?row['Container Type']:row['Size/Type'],
    Seal:row['Seal Number'],Commodity:row.Commodity
  }));
  let extra=[], detail='';
  if(kind==='cro')extra=[['CRO number',releaseNumber(record)],['Empty depot',v['Empty Depot']],['Booking expiry',v['Booking Expiry Date']]];
  if(kind==='hbl')extra=[['House BL number',v['House BL No']],['Master BL number',v['MBL No']],['Place of issue',v['Place of Issue']],['Date of issue',v['Place of Issue Date']],['On board date',v['On Board Date']],['Marks and numbers',v.MarksnNums],['Goods description',v.Description],['Gross weight',v['Gross Weight']],['Packages',v.Packs]];
  if(kind==='summary') {
    extra=[['Currency',v.Currency || 'PKR'],['Estimated cost',money(v['Estimated Total Cost'])],['Estimated revenue',money(v['Estimated Total Revenue'])],['Estimated profit',money(v['Estimated Profit'])]];
    detail=table('Charges',['Charge Type','Charge Description','No of Units','Cost Rate per Unit','Sell Rate per Unit'],lines.Charges || []);
  }
  if(kind==='manifest') {
    extra=[['Manifest reference',v['Manifest Ref #']],['Document number',v['Doc #']],['Transaction number',v['Tran #']],['Terminal',v.Terminal],['Principal',v.Principal],...Object.entries(manifestData?.totals || {})];
    detail=table('Linked jobs',['Job ID','House BL No','Index No','Origin','Destination'],(manifestData?.jobs || []).map(job=>({...job.values,'Job ID':job.number})));
  }
  return `<article class="shipping-document"><div class="shipping-title"><div><p>CARGO ERP</p><h2>${html(option[1])}</h2></div><strong>Internal preview</strong></div>${fields([...general,...extra])}${table('Parties',['Party Type','Party','Party Address'],lines.Parties || [])}${table('Containers',['Container','Size','Seal','Commodity'],containers)}${!containers.length?table('Container summary',['Container Type','Count','Commodity','TEU'],lines['Container Summary'] || []):''}${detail}${v.Remarks?fields([['Remarks',v.Remarks]]):''}<p class="shipping-disclaimer">Generated from saved Cargo ERP data for internal review.</p></article>`;
}
