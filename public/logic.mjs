import { isSeaJobList, jobFieldKeys } from './job-lists.mjs';

export const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const money = value => Number(value || 0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
export function recordValue(record, field) {
  if (['Pre Booking Number','Job ID','Number'].includes(field)) return record.number;
  if (field==='Status' && record.model==='container_movements') return record.values.Status || '';
  if (['Status','State'].includes(field)) return record.state;
  if (field==='Client') return record.values.Customer || '';
  if (field==='Shipment Date') return record.values['Shipment Date'] || record.values['Job Date'] || '';
  if (field==='Date' && record.model==='journal_entries') return record.values['Accounting Date'] || '';
  if (['Invoice Currency','Bill Currency','Credit Note Currency','Refund Currency'].includes(field)) return record.values[field] || record.values.Currency || '';
  if (isSeaJobList(record.model)) {
    return jobFieldKeys(field).map(key=>record.values[key]).find(value=>value!=null && value!=='') ?? '';
  }
  return record.values[field] ?? '';
}
export function parseCsv(text,{delimiter=',',qualifier='"',header=true}={}) {
  const rows=[];let row=[],field='',quoted=false;
  text=text.replace(/^\uFEFF/,'');
  for(let i=0;i<text.length;i++) {
    const c=text[i];
    if(c===qualifier) {if(quoted && text[i+1]===qualifier){field+=qualifier;i++;}else if(quoted || field==='') quoted=!quoted;else throw Error('Unexpected quote in CSV.');}
    else if(c===delimiter && !quoted){row.push(field);field='';}
    else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&text[i+1]==='\n')i++;row.push(field);if(row.some(x=>x!==''))rows.push(row);row=[];field='';}
    else field+=c;
  }
  if(quoted)throw Error('Unclosed quote in CSV.');
  row.push(field);if(row.some(x=>x!==''))rows.push(row);
  if(rows.length<(header?2:1))throw Error(header?'CSV needs a header and at least one record.':'CSV needs at least one record.');
  const headers=header?rows.shift().map(x=>x.trim()):rows[0].map((_,i)=>String(i+1));
  if(headers.some(x=>!x)||new Set(headers).size!==headers.length)throw Error('CSV headers must be unique and nonempty.');
  return rows.map((r,i)=>{if(r.length!==headers.length)throw Error(`CSV row ${i+(header?2:1)} has ${r.length} columns; expected ${headers.length}.`);return Object.fromEntries(headers.map((h,j)=>[h,r[j]]));});
}
