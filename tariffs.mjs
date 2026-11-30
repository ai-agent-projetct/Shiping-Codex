const fail=(message,status=422)=>{const error=new Error(message);error.status=status;throw error;};
const text=value=>String(value ?? '').trim();
const norm=value=>text(value).replace(/\s+/g,' ').toLowerCase();
const flag=value=>value===true || value===1 || /^(true|yes|1)$/i.test(text(value));
const nonzero=value=>value!==undefined && value!==null && value!=='' && value!==false && !/^(0(?:\.0+)?|false)$/i.test(text(value));
const date=value=>{
  const raw=text(value);if(!/^\d{4}-\d{2}-\d{2}$/.test(raw))fail('Use an ISO date (YYYY-MM-DD) when matching tariffs.');
  const parsed=new Date(raw+'T00:00:00Z');if(!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10)!==raw)fail('Tariff date is invalid.');return raw;
};
const amount=value=>{
  if(!/^\d+(?:\.\d{1,6})?$/.test(text(value)) || !Number.isFinite(Number(value)) || Number(value)>1e9)fail('Every rate must be a non-negative number (up to six decimals).');
  return Math.round(Number(value)*100)/100;
};
const operation=value=>/\b(exp|export)\b/i.test(text(value)) ? 'export' : /\b(imp|import)\b/i.test(text(value)) ? 'import' : norm(value);
const mode=value=>/\bsea\b|ocean/i.test(text(value)) ? 'sea' : /\bair\b/i.test(text(value)) ? 'air' : norm(value);
const cargo=value=>/\bfcl\b/i.test(text(value)) ? 'fcl' : /\blcl\b/i.test(text(value)) ? 'lcl' : norm(value);
const measurement=value=>['per shipment','shipment','flat'].includes(norm(value)) ? 'Per Shipment' : ['per container','container'].includes(norm(value)) ? 'Per Container' : null;
const kindName=kind=>kind==='buy' ? 'buy tariff' : kind==='sell' ? 'sell tariff' : fail('Choose Buy or Sell Tariff.');
const unsupportedCommission=row=>['Commission','Commission Based On','Commission Amount/Percentage'].some(name=>nonzero(row[name]));

export function validateTariff(values,{requireRates=false}={}) {
  if(values['Tariff Type'] && !['buy tariff','sell tariff'].includes(norm(values['Tariff Type'])))fail('Tariff Type must be Buy Tariff or Sell Tariff.');
  if(values['Tariff Base'] && !['normal','slab'].includes(norm(values['Tariff Base'])))fail('Tariff Base must be Normal or Slab.');
  if(values['Valid From'])date(values['Valid From']);if(values['Valid to'])date(values['Valid to']);
  if(values['Valid From'] && values['Valid to'] && values['Valid to']<values['Valid From'])fail('Valid to must be on or after Valid From.');
  if(values.Currency && !/^[A-Z]{3}$/.test(text(values.Currency)))fail('Tariff Currency must be a three-letter code.');
  const charges=values.lines?.Charges || [];
  if(!Array.isArray(charges) || charges.length>500)fail('Use at most 500 tariff charge lines.');
  if(requireRates && !charges.length)fail('Add at least one tariff charge before approving.');
  for(const charge of charges) {
    if(!charge || typeof charge!=='object' || Array.isArray(charge))fail('Invalid tariff charge line.');
    for(const name of ['Charges','Measurement Type','Tariff Base'])if(!text(charge[name]))fail(`${name} is required on each tariff line.`);
    if(!['normal','slab'].includes(norm(charge['Tariff Base'])))fail('Tariff Base must be Normal or Slab.');
    const rows=charge.Slabs || [];
    if(!Array.isArray(rows) || rows.length>1000)fail('Use at most 1000 rate rows per charge.');
    if(requireRates && !rows.length)fail('Add a rate row to each tariff charge before approving.');
    for(const row of rows) {
      if(!row || typeof row!=='object' || Array.isArray(row))fail('Invalid tariff rate row.');
      amount(row.Rate);
      for(const name of ['Empty Container','Is HAZ'])if(row[name]!==undefined && typeof row[name]!=='boolean')fail(`${name} must be true or false.`);
      if(row['Commission Amount/Percentage']!==undefined && row['Commission Amount/Percentage']!=='')amount(row['Commission Amount/Percentage']);
    }
  }
  return values;
}

function containerGroups(booking) {
  const summary=booking.lines?.['Container Summary'] || [],details=booking.lines?.['Container Details'] || booking.lines?.['Container Detail'] || [];
  const rows=summary.length ? summary.map(row=>({...row,size:row['Container Type'],quantity:row.Count})) : details.map(row=>({...row,size:row['Container Type'] || row['Size/Type'],quantity:1}));
  const groups=new Map();
  for(const row of rows) {
    const quantity=Number(row.quantity);
    if(!Number.isInteger(quantity) || quantity<0 || quantity>1e6)fail('Container counts must be non-negative whole numbers.');
    if(!quantity)continue;
    const group={size:text(row.size),commodity:text(row.Commodity || booking.Commodity),empty:flag(row['Empty Container'] ?? booking['Empty Job'] ?? booking['MTY Move']),haz:flag(row['Is HAZ'] ?? booking['HAZ?'])};
    const key=JSON.stringify(group),existing=groups.get(key);if(existing){existing.quantity+=quantity;if(existing.quantity>1e6)fail('A combined container group may have at most 1000000 containers.');}else groups.set(key,{...group,quantity});
  }
  return [...groups.values()];
}
function headerReason(tariff,booking,kind,currency,bookingDate) {
  const v=tariff.values;
  if(norm(v['Tariff Type'])!==kindName(kind))return 'Different tariff type.';
  if(text(v.Currency)!==currency)return 'Currency differs; exchange conversion is not supported.';
  if(v['Valid From'] && bookingDate<date(v['Valid From']) || v['Valid to'] && bookingDate>date(v['Valid to']))return 'Outside the validity dates.';
  if(v.Operation && operation(v.Operation)!==operation(booking['Shipment Type']))return 'Shipment operation differs.';
  if(v['Transport Mode'] && mode(v['Transport Mode'])!==mode(booking['Transport Mode']))return 'Transport mode differs.';
  const cargoTypes=Array.isArray(v['Cargo Types']) ? v['Cargo Types'] : text(v['Cargo Types']).split(/[,;]/);
  if(cargoTypes.some(Boolean) && !cargoTypes.some(value=>cargo(value)===cargo(booking['Cargo Type'])))return 'Cargo type differs.';
  for(const field of ['Origin Country','Origin','Origin Port','Destination Country','Destination','Destination Port','Company'])if(text(v[field]) && norm(v[field])!==norm(booking[field]))return `${field} differs.`;
  const carrier=booking['Shipping Line'] || booking.lines?.['Vessel Details']?.[0]?.Carrier;
  if(text(v['Shipping Line']) && norm(v['Shipping Line'])!==norm(carrier))return 'Shipping line differs.';
  const principal=booking.Principal || booking.lines?.Parties?.find(row=>row['Party Type']==='Principal')?.Party;
  if(text(v.Principal) && norm(v.Principal)!==norm(principal))return 'Principal differs.';
  if(flag(v.Transhipment) || flag(booking.Transhipment))return 'Transhipment rate semantics have not been captured.';
  if(flag(v['MTY Move'])!==flag(booking['Empty Job'] ?? booking['MTY Move']))return 'Empty-move status differs.';
  return null;
}
function rowMatches(row,group) {
  return (!text(row['Size Type']) || norm(row['Size Type'])===norm(group.size)) && (!text(row.Commodity) || norm(row.Commodity)===norm(group.commodity)) && (row['Empty Container']===undefined || row['Empty Container']===group.empty) && (row['Is HAZ']===undefined || row['Is HAZ']===group.haz);
}
export function matchTariffs(tariffs,booking,kind) {
  kindName(kind);
  if(!booking || typeof booking!=='object' || Array.isArray(booking))fail('Booking values are required.');
  const currency=text(booking.Currency || 'PKR');if(!/^[A-Z]{3}$/.test(currency))fail('Booking Currency must be a three-letter code.');
  const bookingDate=date(booking.Date || booking['Job Date']),groups=containerGroups(booking),matches=[],excluded=[];
  for(const tariff of tariffs) {
    if(tariff.archived || tariff.state!=='Approved')continue;
    const exclude=reason=>excluded.push({tariffId:tariff.id,tariffNumber:tariff.number,reason});
    try {
      validateTariff(tariff.values,{requireRates:true});
      const reason=headerReason(tariff,booking,kind,currency,bookingDate);if(reason){exclude(reason);continue;}
      for(const [chargeIndex,charge] of (tariff.values.lines?.Charges || []).entries()) {
        if(norm(charge['Tariff Base'])!=='normal' || norm(tariff.values['Tariff Base'])==='slab'){exclude(`${charge.Charges}: Slab thresholds are not implemented.`);continue;}
        const basis=measurement(charge['Measurement Type']);if(!basis){exclude(`${charge.Charges}: only local Per Shipment and Per Container measurements are supported.`);continue;}
        const rows=charge.Slabs;
        if(rows.some(unsupportedCommission)){exclude(`${charge.Charges}: commission calculations are not implemented.`);continue;}
        const add=(row,rateIndex,group,quantity)=>{
          const qualifiers=group ? [norm(group.size),norm(group.commodity),group.empty,group.haz] : [];
          matches.push({key:`${tariff.id}:${tariff.version}:${chargeIndex}:${rateIndex}:${JSON.stringify(qualifiers)}`,group:JSON.stringify([norm(charge.Charges),basis,...qualifiers]),tariffId:tariff.id,tariffVersion:tariff.version,tariffNumber:tariff.number,tariffName:tariff.values['Tariff Name'] || tariff.number,charge:charge.Charges,measurement:basis,currency,quantity,rate:amount(row.Rate),...(group ? {size:group.size,commodity:group.commodity,empty:group.empty,haz:group.haz} : {})});
        };
        if(basis==='Per Shipment') {
          if(rows.length!==1 || text(rows[0]['Size Type']) || text(rows[0].Commodity)){exclude(`${charge.Charges}: Per Shipment requires a single unqualified Normal rate row.`);continue;}
          const flags=groups.length ? groups : [{empty:flag(booking['Empty Job'] ?? booking['MTY Move']),haz:flag(booking['HAZ?'])}];
          if(!flags.every(group=>rowMatches(rows[0],group))){exclude(`${charge.Charges}: hazardous or empty-container flags differ.`);continue;}
          add(rows[0],0,null,1);
        } else {
          if(!groups.length){exclude(`${charge.Charges}: no containers are available for Per Container matching.`);continue;}
          for(const group of groups) {
            const eligible=rows.map((row,index)=>({row,index})).filter(({row})=>rowMatches(row,group));
            if(eligible.length!==1){exclude(`${charge.Charges} (${group.size || 'unspecified size'} / ${group.commodity || 'unspecified commodity'}): ${eligible.length ? 'ambiguous rate rows; refine the qualifiers' : 'no size/commodity/flag match'}.`);continue;}
            add(eligible[0].row,eligible[0].index,group,group.quantity);
          }
        }
      }
    } catch(error){exclude(error.message);}
  }
  return {currency,date:bookingDate,kind,matches,excluded};
}
export function applyTariffs(tariffs,booking,kind,selection) {
  if(!Array.isArray(selection) || !selection.length || selection.length>500 || selection.some(key=>typeof key!=='string' || key.length>1000))fail('Select 1–500 matching tariff rates.');
  const matched=matchTariffs(tariffs,booking,kind),byKey=new Map(matched.matches.map(rate=>[rate.key,rate])),chosen=[...new Set(selection)].map(key=>byKey.get(key) || fail('A selected tariff changed or no longer matches. Fetch again.',409));
  if(new Set(chosen.map(rate=>rate.group)).size!==chosen.length)fail('Select only one rate per charge and container group.');
  const values=structuredClone(booking);values.Currency=matched.currency;values.lines ||= {};values.lines.Charges ||= [];
  for(const rate of chosen) {
    let row=values.lines.Charges.find(line=>line['Tariff Group']===rate.group);
    if(!row){row={'Charge Type':rate.charge,'Charge Description':rate.charge+(rate.size ? ` (${rate.size}${rate.commodity ? ' / '+rate.commodity : ''})` : ''),'Measurement Basis':rate.measurement,'No of Units':rate.quantity,'Cost Rate per Unit':0,'Sell Rate per Unit':0,Currency:rate.currency,'Tariff Group':rate.group};values.lines.Charges.push(row);}
    if(row.Currency && row.Currency!==rate.currency)fail('Existing charge currency differs.');
    if(row['Tariff Sources'] && (typeof row['Tariff Sources']!=='object' || Array.isArray(row['Tariff Sources'])))fail('Existing tariff provenance is invalid.');
    row.Currency=rate.currency;row['No of Units']=rate.quantity;row[kind==='buy' ? 'Cost Rate per Unit' : 'Sell Rate per Unit']=rate.rate;row['Tariff Sources'] ||= {};row['Tariff Sources'][kind]={key:rate.key,id:rate.tariffId,version:rate.tariffVersion,number:rate.tariffNumber};
  }
  if(values.lines.Charges.length>1000)fail('At most 1000 booking charge lines are allowed.');
  return {values,applied:chosen.map(rate=>rate.key)};
}
