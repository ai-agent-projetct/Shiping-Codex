import { cents, numeric, safeAmount, signedCents } from './amounts.mjs';
import { hasJobCharge, jobChargeSides } from './public/job-charge-spec.mjs';

function fail(message,status=422) {
  throw Object.assign(Error(message),{status});
}

export function jobChargesLocked(record) {
  return record.archived || ['Cancelled','Completed'].includes(record.state);
}

export const isBilledJobCharge=row=>Boolean(row.Status || row['Due Amount']!=null);

export function jobChargeSheet(record, side) {
  const spec=jobChargeSides[side], values=record.values;
  const currency=values.Currency || 'PKR';
  const homeCurrency=values['Company Currency'] || values['Home Currency'] || currency;
  const party=values[spec.party] || values.lines?.Parties?.find(row=>row['Party Type']===spec.party)?.Party || '';
  const rows=(values.lines?.Charges || []).flatMap((row,index)=>{
    if (!hasJobCharge(row,side)) return [];
    const lineCurrency=row.Currency || currency;
    const amount=safeAmount(Math.round(numeric(row['No of Units'],'No of Units',1e6)*cents(row[spec.rate],'Rate per Unit')))/100;
    return [{index,values:{
      'Charge Details':row['Charge Type'] || '',
      'Charge Description':row['Charge Description'] || '',
      [spec.party]:row[spec.party] || party,
      'PP/CC':row['PP/CC'] || '',
      'Measurement Basis':row['Measurement Basis'] || '',
      'Container Type':row['Container Type'] || '',
      'Margin per Unit':row['Margin per Unit'] ?? '',
      'No of Units':row['No of Units'] ?? '',
      Currency:lineCurrency,
      'Rate per Unit':row[spec.rate] ?? '',
      'Exchange Rate':lineCurrency===homeCurrency ? 1 : '',
      Amount:amount,
      'Amount(Home Currency)':lineCurrency===homeCurrency ? amount : '',
      'Due Amount':row['Due Amount'] ?? '',
      Status:row.Status || ''
    }}];
  });
  return {rows,defaults:{[spec.party]:party,'No of Units':1,Currency:currency,'Exchange Rate':currency===homeCurrency?1:''}};
}

function requiredText(value,name) {
  if (typeof value!=='string' || !value.trim() || value.length>250) fail(`${name} is required and must be at most 250 characters.`);
  return value.trim();
}

export function saveManualJobCharge(record, side, index, fields) {
  const spec=jobChargeSides[side];
  if (!fields || typeof fields!=='object' || Array.isArray(fields)) fail('Enter a charge line.');
  const values=structuredClone(record.values);
  values.lines ||= {};
  const rows=values.lines.Charges ||= [];
  const existing=index===null ? null : rows[index];
  if (index!==null && (!Number.isSafeInteger(index) || !existing || !hasJobCharge(existing,side))) {
    fail('Charge line changed. Reload the list.',409);
  }
  if (existing && isBilledJobCharge(existing)) fail('Charges with billing details must be edited from their billing workflow.');
  const currency=values.Currency || 'PKR';
  if (fields.Currency!==currency || (existing?.Currency && existing.Currency!==currency)) fail(`Enter the charge in the job currency (${currency}).`);
  const terms=fields['PP/CC'] || '';
  if (!['','PPX','CCX'].includes(terms)) fail('Select Prepaid or Collect.');
  const units=numeric(fields['No of Units'],'No of Units',1e6);
  if (!units) fail('No of Units must be greater than zero.');
  if (fields['Rate per Unit']==='' || fields['Rate per Unit']==null) fail('Rate per Unit is required.');
  const amount=cents(fields['Rate per Unit'],'Rate per Unit')/100;
  const row={
    'Charge Side':side,
    'Charge Type':requiredText(fields['Charge Details'],'Charge Details'),
    'Charge Description':requiredText(fields['Charge Description'],'Charge Description'),
    [spec.party]:requiredText(fields[spec.party],spec.party),
    'Measurement Basis':requiredText(fields['Measurement Basis'],'Measurement Basis'),
    'Container Type':existing?.['Container Type'] || '',
    'PP/CC':terms,
    'No of Units':units,
    Currency:currency,
    [spec.rate]:amount
  };
  if (fields['Margin per Unit']!=null && fields['Margin per Unit']!=='') {
    row['Margin per Unit']=signedCents(fields['Margin per Unit'],'Margin per Unit')/100;
  }
  const companion=side==='revenue'?'cost':'revenue';
  if (!existing) {
    rows.push(row);
  } else if (hasJobCharge(existing,companion)) {
    delete existing[spec.rate];
    if (existing['Charge Side']===side) delete existing['Charge Side'];
    if (existing['Tariff Sources']) delete existing['Tariff Sources'][spec.tariff];
    rows.splice(index+1,0,row);
  } else {
    rows[index]=row;
  }
  return values;
}
