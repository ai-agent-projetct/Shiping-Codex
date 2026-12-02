import { applyTariffs, matchTariffs } from './tariffs.mjs';

const jobsByShipment={Export:'export_jobs',Import:'import_jobs'};
const types={buy:'Buy Tariff',sell:'Sell Tariff'};
const lockedStates=new Set(['Cancelled','Completed']);
const simpleText=value=>typeof value==='string'?value.trim():'';
const canonical=value=>simpleText(value).toLowerCase();
const voyageOf=values=>values['Voyage No'] || values['Voyage Number'] || '';
const stripLabel=value=>simpleText(value).replace(/^\[(?:EXP|IMP)\]\s*/i,'');
const same=(a,b)=>canonical(a)===canonical(b);
function fail(message,status=422) { throw Object.assign(Error(message),{status}); }

export function chargeAssignmentOptions(records,tariffs) {
  const voyages=new Map();
  for(const job of records) {
    if(job.archived || lockedStates.has(job.state))continue;
    const shipment=Object.keys(jobsByShipment).find(name=>jobsByShipment[name]===job.model);
    const v=job.values,voyage=voyageOf(v);
    if(!shipment || !simpleText(v.Vessel) || !simpleText(voyage))continue;
    const row={shipment,vessel:v.Vessel,voyage};
    voyages.set(JSON.stringify(row),row);
  }
  return {
    voyages:[...voyages.values()],
    tariffs:tariffs.filter(t=>!t.archived&&t.state==='Approved').map(t=>({id:t.id,version:t.version,number:t.number,type:t.values['Tariff Type'],label:t.values['Tariff Name'] || t.number}))
  };
}

export function assignmentFilters(input) {
  const {shipment,kind,tariffId,principal}=input;
  const vessel=simpleText(input.vessel),voyage=simpleText(input.voyage),jobNumber=simpleText(input.jobNumber);
  if(!Object.hasOwn(jobsByShipment,shipment) || !vessel || !voyage || !Object.hasOwn(types,kind) || !Number.isSafeInteger(tariffId) || tariffId<1)fail('Select Shipment Type, Vessel, Voyage Number, Tariff Type and Charge Tariff.');
  if(principal===true)fail('Principal allocation rules are required before applying charges to a principal.');
  if(vessel.length>250 || voyage.length>250 || jobNumber.length>150)fail('Use a vessel, voyage and job number from the local job list.');
  return {shipment,model:jobsByShipment[shipment],vessel,voyage,kind,tariffId,jobNumber};
}

export function jobTariffInput(job,shipment) {
  const v=job.values, lines=v.lines || {};
  const jobContainers=lines['Container Detail'];
  const tariffLines={...lines};
  if(jobContainers?.length) {
    delete tariffLines['Container Summary'];
    delete tariffLines['Container Details'];
  }
  return {
    ...v,
    Date:v['Job Date'] || v['Shipment Date'] || v.Date,
    'Shipment Type':v['Shipment Type'] || shipment || (job.model==='export_jobs'?'Export':'Import'),
    'Origin Port':v['Port Of Loading'] || v['Origin Port'],
    'Destination Port':v['Port Of Discharge'] || v['Destination Port'],
    lines:tariffLines
  };
}
function isEligible(job,filters) {
  const v=job.values;
  return job.model===filters.model && !job.archived && !lockedStates.has(job.state) &&
    same(v.Vessel,filters.vessel) && same(voyageOf(v),filters.voyage) &&
    (!filters.jobNumber || canonical(job.number).includes(canonical(filters.jobNumber))) &&
    (!v['Shipment Type'] || same(stripLabel(v['Shipment Type']),filters.shipment));
}

export function previewChargeAssignment(records,tariff,filters) {
  if(!tariff || tariff.archived || tariff.state!=='Approved' || !same(tariff.values['Tariff Type'],types[filters.kind]))fail('Choose an approved tariff of the selected type.');
  const eligible=records.filter(job=>isEligible(job,filters));
  if(eligible.length>200)fail('This voyage has over 200 eligible jobs. Narrow the selection using a job number.');
  return eligible.map(job=>{
    const preview={id:job.id,version:job.version,number:job.number,state:job.state,hbl:job.values['House BL No']||'',date:job.values['Job Date']||job.values['Shipment Date']||'',matches:[],excluded:[]};
    try {
      const pricing=matchTariffs([tariff],jobTariffInput(job,filters.shipment),filters.kind);
      // A tariff can contain overlapping charge definitions. Require a single result
      // for each charge group before accepting the row as part of a batch.
      const frequencies=new Map();
      for(const rate of pricing.matches)frequencies.set(rate.group,(frequencies.get(rate.group)||0)+1);
      preview.matches=pricing.matches.filter(rate=>frequencies.get(rate.group)===1);
      preview.excluded=pricing.excluded.map(row=>row.reason);
      if(preview.matches.length!==pricing.matches.length)preview.excluded.push('Ambiguous charge groups were excluded.');
    } catch(error) {
      if(!error.status)throw error;
      preview.excluded=[error.message];
    }
    return preview;
  });
}

export function assignJobCharges(job,tariff,filters,selection) {
  const row=previewChargeAssignment([job],tariff,filters)[0];
  if(!row || job.version!==selection.version)fail('One of the selected jobs changed. Get jobs again.',409);
  const keys=new Set(row.matches.map(rate=>rate.key));
  if(!Array.isArray(selection.rates) || !selection.rates.length || selection.rates.length>500 || selection.rates.some(key=>!keys.has(key)))fail('A selected rate changed or no longer applies. Get jobs again.',409);
  const result=applyTariffs([tariff],jobTariffInput(job,filters.shipment),filters.kind,selection.rates);
  return {
    count:result.applied.length,
    values:{...job.values,Currency:result.values.Currency,lines:{...job.values.lines,Charges:result.values.lines.Charges}}
  };
}
