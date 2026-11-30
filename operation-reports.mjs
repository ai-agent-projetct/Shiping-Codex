const reportTypes=['Vessel List','Container List','Loading List','Job List','Job Statistics','DO Status','Agreed Diff Report'];
const titles={freight_manifest:'Freight Manifest Report',operation:'Operation Report',principal_soa:'Principal SOA Report',container_maintainance:'Container Maintainance Report',cro:'CRO Reports',repair_jobs:'Repair Jobs',container_lines:'Container lines'};
const croTypes=['Operations : CRO Report','CRO - Customer Wise'];
const croDateBases=['Booking Date','Sailing Date'];
const fail=message=>{const e=new Error(message);e.status=422;throw e;};
const normal=value=>String(value??'').trim().toLowerCase();
const match=(actual,expected)=>!expected||normal(actual)===normal(expected);
function date(value){const text=String(value||'').slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(text))return '';const parsed=new Date(text+'T00:00:00Z');return !Number.isNaN(parsed.getTime())&&parsed.toISOString().slice(0,10)===text?text:'';}
function count(value){const n=Number(value);if(!Number.isSafeInteger(n)||n<0||n>1000000)fail('Invalid local container summary count.');return n;}
const party=(v,type)=>v[type]||(v.lines?.Parties||[]).find(row=>normal(row['Party Type'])===normal(type))?.Party||'';
function containers(job){
  const v=job.values,rows=v.lines?.['Container Detail']?.length?v.lines['Container Detail']:v.lines?.['Container Details']||[];
  if(rows.length)return [...new Map(rows.map((row,index)=>[String(row.Container||row['Container Number']||`row-${index}`),{...row,number:row.Container||row['Container Number']||'',type:row['Size/Type']||row['Container Type']||'',ownership:row['Container Ownership']||row.Ownership||v['Container Ownership']||'',count:1}])).values()];
  return (v.lines?.['Container Summary']||[]).map(row=>({...row,number:'',type:row['Container Type']||'',ownership:row['Container Ownership']||row.Ownership||v['Container Ownership']||'',count:count(row.Count)}));
}
function jobDetails(job,manifest){
  const v=job.values,m=manifest?.values||{};
  return {'Job ID':job.number,'House BL No':v['House BL No']||'','Master BL No':v['Master BL No']||v['MBL No']||'','Shipment Type':v['Shipment Type']||'', 'Job Date':date(v['Job Date']||v['Shipment Date']||v.Date),'Sailing Date':date(v['Sailing Date']),'Arrival Date':date(v['Arrival Date']||m['Arrival Date']),Vessel:v.Vessel||m.Vessel||'','Voyage Number':v['Voyage Number']||v['Voyage No']||m['Voyage #']||'','Port of Loading':v['Port Of Loading']||v['Origin Port']||'','Port of Discharge':v['Port Of Discharge']||v['Destination Port']||'',Principal:party(v,'Principal')||m.Principal||'','Overseas Agent':party(v,'Overseas Agent')||v.OverseasAgent||m.OverseasAgent||'','Shipping Line':v['Shipping Line']||m['Shipping Line/Agent']||'','Transport Mode':v['Transport Mode']||'','Job Type':v['Job Type']||v['Shipment Job Type']||'','Sales Team':v['Sales Team']||'',State:job.state,model:job.model,recordId:job.id};
}
const cols=names=>names.map(key=>({key,label:key}));
const localBasis='Local shipping records only. No source data is fetched and no manifest, EDI or financial statement is transmitted.';
export const jobPrincipals=values=>(values.lines?.Parties || []).filter(row=>normal(row['Party Type'])==='principal').map(row=>String(row.Party || '').trim()).filter(Boolean);

function childRecordReport(records,kind,input,options) {
  const search=String(input.search || '').trim().slice(0,160),active=records.filter(r=>!r.archived);
  let rows=[],columns=[],choices={},basis='';
  if(kind==='repair_jobs') {
    columns=cols(['Repair Request','Activity','Description','Vendor','Quantity','Unit Price','Currency','Subtotal','Status']);
    rows=active.filter(r=>r.model==='repairs').flatMap(r=>(r.values.lines?.['Repair Job'] || []).map(row=>({...row,'Repair Request':r.number,Currency:row.Currency || r.values.Currency,model:r.model,recordId:r.id})));
    basis='Repair job lines from saved requests. Open a request to modify its repair jobs.';
  } else {
    columns=cols(['Container','Service Job','House BL No','Size/Type','Seal Number','Principal']);
    const jobs=active.filter(record=>['export_jobs','import_jobs'].includes(record.model));
    rows=jobs.flatMap(job=>containers(job).filter(row=>row.number).map(row=>({Container:row.number,'Service Job':job.number,'House BL No':job.values['House BL No'],
      'Size/Type':row.type,'Seal Number':row['Seal Number'],Principal:jobPrincipals(job.values).join(', '),model:job.model,recordId:job.id})));
    basis='Saved container lines linked to export and import jobs.';
    choices={
      jobs:jobs.filter(job=>jobPrincipals(job.values).length).map(({id,model,number,version})=>({id,model,number,version})),
      containers:active.filter(r=>r.model==='container_registry'&&r.values['Container Number']).map(r=>r.values['Container Number'])
    };
  }
  rows=rows.filter(row=>columns.some(({key})=>normal(row[key]).includes(normal(search))));
  if(kind==='repair_jobs' && columns.some(({key})=>key===input.field) && input.contains) {
    const contains=normal(input.contains).slice(0,160);
    rows=rows.filter(row=>normal(row[input.field]).includes(contains));
  }
  const total=rows.length,page=Math.max(1,Math.min(100000,parseInt(input.page)||1)),limit=Math.max(1,Math.min(200,parseInt(input.limit)||80));
  return {kind,title:titles[kind],implemented:true,filters:{search},columns,rows:options.paginate===false?rows:rows.slice((page-1)*limit,page*limit),total,page,limit,basis,warnings:[],unmetInputs:[],options:choices};
}

function croReport(records,input,options) {
  const filters=Object.fromEntries(['from','to','vessel','voyageNumber','commodity','shipper','clearingAgent'].map(key=>[key,String(input[key] || '').trim().slice(0,500)]));
  filters.reportType=input.reportType || croTypes[0];
  filters.basedOn=input.basedOn || croDateBases[0];
  if(!croTypes.includes(filters.reportType))fail('Choose a CRO report type.');
  if(!croDateBases.includes(filters.basedOn))fail('Choose Booking Date or Sailing Date.');
  for(const key of ['from','to'])if(filters[key]&&!date(filters[key]))fail(`Invalid ${key} date. Use YYYY-MM-DD.`);
  if(filters.from&&filters.to&&filters.from>filters.to)fail('From date must be on or before To date.');

  const jobs=new Map(records.filter(r=>r.model==='export_jobs'&&!r.archived).map(r=>[r.id,r.values]));
  const warnings=[];
  let missingDates=0;
  const candidates=records.filter(record=>record.model==='bookings'&&!record.archived&&(record.values['CRO No'] || ['CRO Generated','To Approve','Approved','Editing Approved Job'].includes(record.state))).map(record=>{
    const v=record.values, job=jobs.get(Number(v['Service Job ID'])) || {};
    const vessels=v.lines?.['Vessel Details']?.length ? v.lines['Vessel Details'] : [{Vessel:job.Vessel || v.Vessel,'Voyage Number':job['Voyage No'] || v['Voyage Number'] || v['Voyage No'],'Sailing Date':job['Sailing Date'] || v['Sailing Date']}];
    const commodities=[...new Set([v.Commodity,...(v.lines?.['Container Details'] || []).map(row=>row.Commodity),...(v.lines?.['Container Summary'] || []).map(row=>row.Commodity)].filter(Boolean))];
    return {record,v,job,vessels,commodities,shipper:party(v,'Shipper'),clearingAgent:party(v,'Clearing Agent')};
  });
  const filterOptions={
    Vessel:[...new Set(candidates.flatMap(row=>row.vessels.map(v=>v.Vessel)).filter(Boolean))].sort(),
    'Voyage Number':[...new Set(candidates.flatMap(row=>row.vessels.map(v=>v['Voyage Number'])).filter(Boolean))].sort(),
    Commodity:[...new Set(candidates.flatMap(row=>row.commodities))].sort(),
    Shipper:[...new Set(candidates.map(row=>row.shipper).filter(Boolean))].sort(),
    'Clearing Agent':[...new Set(candidates.map(row=>row.clearingAgent).filter(Boolean))].sort()
  };
  const rows=[];
  const customerWise=filters.reportType===croTypes[1];
  for(const {record,v,job,vessels,commodities,shipper,clearingAgent} of candidates) {
    if(!match(shipper,filters.shipper)||!match(clearingAgent,filters.clearingAgent))continue;
    if(filters.commodity&&!commodities.some(commodity=>match(commodity,filters.commodity)))continue;
    const selected=vessels.filter(vessel=>match(vessel.Vessel,filters.vessel)&&match(vessel['Voyage Number'],filters.voyageNumber));
    if(!selected.length)continue;
    const bookingDate=date(v.Date);
    const dated=selected.map(vessel=>{
      const matchesJob=Boolean(job['Sailing Date'])&&match(vessel.Vessel,job.Vessel)&&match(vessel['Voyage Number'],job['Voyage No']);
      return {vessel,sailingDate:date(vessel['Sailing Date']||v['Sailing Date']||(matchesJob?job['Sailing Date']:''))};
    });
    const dateOf=row=>filters.basedOn==='Sailing Date'?row.sailingDate:bookingDate;
    const chosen=dated.find(row=>!filters.from&&!filters.to || dateOf(row)&&(!filters.from||dateOf(row)>=filters.from)&&(!filters.to||dateOf(row)<=filters.to));
    if(!chosen){if(!dated.some(dateOf))missingDates++;continue;}
    rows.push({'CRO No':v['CRO No'] || 'CRO-'+record.number,Booking:record.number,Customer:v.Customer || '',Shipper:shipper,'Clearing Agent':clearingAgent,'Booking Date':bookingDate,'Sailing Date':chosen.sailingDate,Vessel:chosen.vessel.Vessel || '','Voyage Number':chosen.vessel['Voyage Number'] || '',Commodity:commodities.join(', '),'Origin Port':v['Origin Port'] || '','Destination Port':v['Destination Port'] || '',State:record.state,model:'bookings',recordId:record.id});
  }
  if(missingDates) warnings.push(`${missingDates} booking(s) were excluded because they lack the selected date.`);
  if(customerWise)rows.sort((a,b)=>a.Customer.localeCompare(b.Customer)||b['Booking Date'].localeCompare(a['Booking Date']));
  const columns=cols(customerWise?['Customer','CRO No','Booking','Booking Date','Sailing Date','Vessel','Voyage Number','Commodity','State']:['CRO No','Booking','Booking Date','Sailing Date','Vessel','Voyage Number','Customer','Shipper','Clearing Agent','Commodity','Origin Port','Destination Port','State']);
  const page=Math.max(1,Math.min(100000,parseInt(input.page)||1)),limit=Math.max(1,Math.min(200,parseInt(input.limit)||80));
  return {kind:'cro',title:titles.cro,implemented:true,basis:'Local container release records. The customer view sorts by customer and lists each booking once.',filters,columns,rows:options.paginate===false?rows:rows.slice((page-1)*limit,page*limit),total:rows.length,page,limit,warnings,unmetInputs:[],options:filterOptions};
}

export function buildOperationReport(records,kind,input={},options={}){
  if(!Object.hasOwn(titles,kind)){const e=new Error('Unknown operation report.');e.status=404;throw e;}
  if(kind==='cro')return croReport(records,input,options);
  if(['repair_jobs','container_lines'].includes(kind))return childRecordReport(records,kind,input,options);
  const filters=Object.fromEntries(['from','to','sailingDate','shipmentType','vessel','voyageNumber','portOfLoading','portOfDischarge','principal','overseasAgent','shippingLine','jobType','transportMode','serviceJobs','reportType','ownership','salesTeam','basedOn','month','year','doIssue','detention'].map(key=>[key,String(input[key]||'').trim().slice(0,500)]));
  for(const key of ['from','to','sailingDate'])if(filters[key]&&!date(filters[key]))fail(`Invalid ${key} date. Use YYYY-MM-DD.`);
  if(filters.from&&filters.to&&filters.from>filters.to)fail('From date must be on or before To date.');
  if(filters.ownership&&!['ALL','SOC','COC'].includes(filters.ownership))fail('Choose ALL, SOC or COC ownership.');
  if(filters.basedOn&&!['Job Date','Sailing Date / Arrival date'].includes(filters.basedOn))fail('Unsupported date basis.');
  const active=records.filter(r=>!r.archived),manifests=new Map(active.filter(r=>r.model==='manifest').map(r=>[r.id,r]));
  const jobs=active.filter(r=>['export_jobs','import_jobs'].includes(r.model)).map(job=>({job,detail:jobDetails(job,manifests.get(Number(job.values['Manifest ID']))),containers:containers(job)}));
  const optionsFor={};for(const field of ['Shipment Type','Vessel','Voyage Number','Port of Loading','Port of Discharge','Principal','Overseas Agent','Shipping Line','Job Type','Transport Mode','Sales Team'])optionsFor[field]=[...new Set(jobs.map(j=>j.detail[field]).filter(Boolean))].sort();
  optionsFor['Service Jobs']=jobs.map(j=>j.job.number);
  const selected=filters.serviceJobs?new Set(filters.serviceJobs.split(',').map(x=>x.trim()).filter(Boolean)):null;
  const fieldFilters={shipmentType:'Shipment Type',vessel:'Vessel',voyageNumber:'Voyage Number',portOfLoading:'Port of Loading',portOfDischarge:'Port of Discharge',principal:'Principal',overseasAgent:'Overseas Agent',shippingLine:'Shipping Line',jobType:'Job Type',transportMode:'Transport Mode',salesTeam:'Sales Team'};
  const warnings=[],unmetInputs=[];let missingDates=0,missingOwnership=0;
  const selectedJobs=jobs.filter(({job,detail,containers:rows})=>{
    if(Object.entries(fieldFilters).some(([key,field])=>!match(detail[field],filters[key])))return false;
    if(selected&&!selected.has(job.number)&&!selected.has(String(job.id)))return false;
    const based=filters.basedOn==='Sailing Date / Arrival date'?(job.model==='import_jobs'?detail['Arrival Date']:detail['Sailing Date']):detail['Job Date'];
    if((filters.from||filters.to)&&!based){missingDates++;return false;}
    if(filters.from&&based<filters.from||filters.to&&based>filters.to)return false;
    if(filters.sailingDate&&!match(detail['Sailing Date'],filters.sailingDate))return false;
    if(filters.ownership&&filters.ownership!=='ALL'){
      if(!rows.some(row=>row.ownership)){missingOwnership++;return false;}
      if(!rows.some(row=>match(row.ownership,filters.ownership)))return false;
    }
    return true;
  });
  if(missingDates)warnings.push(`${missingDates} job(s) without the selected date basis were excluded.`);
  if(missingOwnership)warnings.push(`${missingOwnership} job(s) without explicit container ownership were excluded. Ownership is not inferred from a principal or container prefix.`);
  const scopedContainers=item=>item.containers.filter(row=>!filters.ownership||filters.ownership==='ALL'||match(row.ownership,filters.ownership));
  const numberOf=item=>scopedContainers(item).reduce((sum,row)=>sum+row.count,0);
  let rows=[],columns=[],implemented=true,basis=localBasis;
  if(kind==='principal_soa'){
    implemented=false;unmetInputs.push('Principal-level charge allocations, principal settlement balances, verified DO issue events and detention tariffs are not available in the captured local schema.');
    columns=cols(['Principal','Currency','Amount']);basis+=' Principal SOA amounts are deliberately not calculated from unrelated invoice totals.';
  }else if(kind==='container_maintainance'){
    columns=cols(['Charge Details','NVOCC Job','Currency','Total Amount','Total Amount (Exl. Tax)']);
    let missingLinks=0;
    for(const repair of active.filter(r=>r.model==='repairs')){
      const v=repair.values,reference=v['NVOCC Job']||v['Service Job ID']||v['Job ID'];
      const target=jobs.find(j=>j.job.number===String(reference)||String(j.job.id)===String(reference));
      if(!target){missingLinks++;continue;}
      if(!selectedJobs.some(j=>j.job.id===target.job.id))continue;
      for(const charge of v.lines?.['Repair Job']||[])rows.push({'Charge Details':charge.Description||charge.Activity||'','NVOCC Job':target.job.number,Currency:charge.Currency||v.Currency||'Unspecified','Total Amount':charge.Total??'','Total Amount (Exl. Tax)':charge.Subtotal??'',model:repair.model,recordId:repair.id});
    }
    if(missingLinks)warnings.push(`${missingLinks} repair request(s) without an explicit local job link were excluded.`);
    warnings.push('Only explicitly linked local repair charges are shown. A blank tax-inclusive amount means no tax-inclusive charge total was stored; zero tax is not assumed.');
    if(!rows.length)unmetInputs.push('No repair-charge records with an explicit NVOCC Job / Service Job ID / Job ID link are available.');
    basis+=' This reproduces the captured list columns, not an inferred principal charge allocation.';
  }else{
    const type=filters.reportType||(kind==='freight_manifest'?'Freight Manifest 4C':'Job List');
    if(kind==='operation'&&!reportTypes.includes(type))fail('Choose a captured Operation Report type.');
    if(kind==='freight_manifest'&&!['Freight Manifest 4C','Freight Summary','Freight Recapitulation'].includes(type))fail('Choose a captured Freight Manifest report type.');
    if(['DO Status','Agreed Diff Report','Freight Recapitulation'].includes(type)){
      implemented=false;unmetInputs.push(type==='DO Status'?'Verified delivery-order issuance, release and validity-state events are unavailable.':type==='Agreed Diff Report'?'Agreed-rate baselines and the source difference-calculation rules are unavailable.':'Verified freight charge allocation, currencies and source recapitulation rules are unavailable.');
      columns=cols(['Job ID']);
    }else if(type==='Job List'||type==='Freight Manifest 4C'){
      columns=cols(['Job ID','Shipment Type','Job Date','House BL No','Master BL No','Vessel','Voyage Number','Port of Loading','Port of Discharge','Principal','Containers','State']);
      rows=selectedJobs.map(item=>({...item.detail,Containers:numberOf(item)}));
    }else if(type==='Container List'||type==='Loading List'){
      columns=cols(['Job ID','House BL No','Vessel','Voyage Number','Port of Loading','Port of Discharge','Container Number','Size/Type','Seal Number','Ownership','Count']);
      rows=selectedJobs.flatMap(item=>scopedContainers(item).map(row=>({...item.detail,'Container Number':row.number,'Size/Type':row.type,'Seal Number':row['Seal Number']||'',Ownership:row.ownership,Count:row.count})));
      if(rows.some(row=>!row['Container Number']))warnings.push('Rows without a container number come from stored container summaries. Actual container identities and seal numbers are not fabricated.');
    }else{
      const groupFields=type==='Job Statistics'?['Shipment Type','State']:['Vessel','Voyage Number','Port of Loading','Port of Discharge'];
      columns=cols([...groupFields,'Jobs','Containers','20FT','40FT']);
      const groupedJobs=type==='Vessel List'?selectedJobs.filter(item=>item.detail.Vessel):selectedJobs;
      if(groupedJobs.length!==selectedJobs.length)warnings.push(`${selectedJobs.length-groupedJobs.length} job(s) without a stored vessel were excluded from Vessel List.`);
      const groups=new Map();for(const item of groupedJobs){const key=JSON.stringify(groupFields.map(field=>item.detail[field]));if(!groups.has(key))groups.set(key,{...Object.fromEntries(groupFields.map(field=>[field,item.detail[field]])),Jobs:0,Containers:0,'20FT':0,'40FT':0,model:item.job.model,recordId:item.job.id});const group=groups.get(key);group.Jobs++;for(const row of scopedContainers(item)){group.Containers+=row.count;if(/^20/.test(row.type))group['20FT']+=row.count;if(/^40/.test(row.type))group['40FT']+=row.count;}}rows=[...groups.values()];
      if(type==='Freight Summary')warnings.push('This is a local job/container count summary. Financial freight summary columns and the source XLS layout have not been recovered.');
    }
    if(kind==='freight_manifest')warnings.push('Download is an accurately labeled local CSV. The original XLS / Freight Manifest 4C document layout and any financial freight columns are not reproduced.');
  }
  const total=rows.length,page=Math.max(1,Math.min(100000,parseInt(input.page)||1)),limit=Math.max(1,Math.min(200,parseInt(input.limit)||80));
  if(kind==='freight_manifest'){
    const missing=[['from','From'],['to','To'],['sailingDate','Sailing Date']].filter(([key])=>!filters[key]).map(([,label])=>label);
    if(missing.length){implemented=false;unmetInputs.push(`Complete the captured required filters: ${missing.join(', ')}.`);rows=[];}
  }
  return {kind,title:titles[kind],implemented,localOnly:true,basis,filters,columns,rows:options.paginate===false?rows:rows.slice((page-1)*limit,page*limit),total:implemented?total:0,page,limit,warnings,unmetInputs,options:optionsFor};
}

export function operationReportCsv(report){
  if(!report.implemented)fail(report.unmetInputs.join(' ')||'This source report is unavailable.');
  const quote=value=>{let text=String(value??'');if(typeof value==='string'&&/^[\s]*[=+\-@]/.test(text))text="'"+text;return '"'+text.replaceAll('"','""')+'"';};
  return '\uFEFF'+[report.columns.map(c=>c.label),...report.rows.map(row=>report.columns.map(c=>row[c.key]))].map(row=>row.map(quote).join(',')).join('\r\n');
}
