import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOperationReport, operationReportCsv } from '../operation-reports.mjs';
import { renderOperationReport, operationReportAction } from '../public/operation-reports.mjs';

const job=(id,model,values,extra={})=>({id,model,number:`JOB-${id}`,state:'Created',values,...extra});
const records=[
  {id:9,model:'manifest',values:{Vessel:'Joined Vessel','Voyage #':'002',Principal:'Principal P',OverseasAgent:'Agent G','Arrival Date':'2026-01-04','Shipping Line/Agent':'Local Line'}},
  job(1,'export_jobs',{'Job Date':'2026-01-01','Sailing Date':'2026-01-03','Shipment Type':'Export',Vessel:'Vessel A','Voyage No':'001','Port Of Loading':'PKKHI','Port Of Discharge':'AEJEA','Sales Team':'Team A',lines:{Parties:[{'Party Type':'Principal',Party:'Principal P'}],'Container Detail':[{Container:'C1','Size/Type':'20GP','Container Ownership':'SOC'},{Container:'C2','Size/Type':'40HC','Container Ownership':'COC'}]}}),
  job(2,'import_jobs',{'Job Date':'2026-01-02','Shipment Type':'Import','Manifest ID':9,lines:{'Container Detail':[{Container:'C3','Size/Type':'40GP','Container Ownership':'COC'}]}}),
  job(3,'export_jobs',{'Job Date':'2026-01-01'}, {archived:true}),
  job(4,'export_jobs',{'Shipment Type':'Export',lines:{'Container Summary':[{'Container Type':'40HC',Count:3}]}})
];

test('job and vessel reports use local export/import data and explicit linked manifest fields',()=>{
  const all=buildOperationReport(records,'operation',{reportType:'Job List',ownership:'ALL'});
  assert.equal(all.total,3);
  assert.equal(all.rows.find(r=>r['Job ID']==='JOB-2').Vessel,'Joined Vessel');
  const filtered=buildOperationReport(records,'operation',{reportType:'Job List',shipmentType:'Export',principal:'Principal P',salesTeam:'Team A'});
  assert.equal(filtered.total,1);
  const vessels=buildOperationReport(records,'operation',{reportType:'Vessel List'});
  assert.equal(vessels.total,2);
  assert.ok(vessels.warnings.some(w=>w.includes('without a stored vessel')));
});

test('container/loading reports do not infer ownership or invent container identities',()=>{
  for(const reportType of ['Container List','Loading List']){
    const report=buildOperationReport(records,'operation',{reportType,ownership:'COC'});
    assert.deepEqual(report.rows.map(r=>r['Container Number']),['C2','C3']);
    assert.ok(report.warnings.some(w=>w.includes('Ownership is not inferred')));
  }
  const all=buildOperationReport(records,'operation',{reportType:'Container List',ownership:'ALL'});
  const summary=all.rows.find(r=>r['Job ID']==='JOB-4');
  assert.equal(summary.Count,3);
  assert.equal(summary['Container Number'],'');
  assert.ok(all.warnings.some(w=>w.includes('not fabricated')));
});

test('operation dates use the selected local basis and job statistics count stored containers',()=>{
  const dated=buildOperationReport(records,'operation',{reportType:'Job List',from:'2026-01-03',to:'2026-01-04',basedOn:'Sailing Date / Arrival date'});
  assert.deepEqual(dated.rows.map(r=>r['Job ID']),['JOB-1','JOB-2']);
  assert.ok(dated.warnings.some(w=>w.includes('without the selected date basis')));
  const stats=buildOperationReport(records,'operation',{reportType:'Job Statistics'});
  const exports=stats.rows.find(r=>r['Shipment Type']==='Export');
  assert.equal(exports.Jobs,2);
  assert.equal(exports.Containers,5);
  assert.equal(exports['20FT'],1);
  assert.equal(exports['40FT'],4);
  assert.throws(()=>buildOperationReport(records,'operation',{from:'2026-02-30'}),/Invalid from date/);
});

test('freight export is truthful CSV and requires captured date filters',()=>{
  const missing=buildOperationReport(records,'freight_manifest');
  assert.equal(missing.implemented,false);
  assert.match(missing.unmetInputs.join(' '),/Sailing Date/);
  const report=buildOperationReport(records,'freight_manifest',{from:'2026-01-01',to:'2026-01-02',sailingDate:'2026-01-03',reportType:'Freight Manifest 4C'});
  assert.equal(report.total,1);
  assert.equal(report.rows[0]['Job ID'],'JOB-1');
  assert.ok(report.warnings.some(w=>w.includes('local CSV')));
  assert.match(operationReportCsv(report),/JOB-1/);
});

test('DO status, agreed difference, principal SOA and freight recapitulation do not invent amounts',()=>{
  for(const reportType of ['DO Status','Agreed Diff Report']){
    const report=buildOperationReport(records,'operation',{reportType});assert.equal(report.implemented,false);assert.equal(report.rows.length,0);assert.ok(report.unmetInputs.length);assert.throws(()=>operationReportCsv(report));
  }
  const soa=buildOperationReport([...records,{model:'invoices',values:{Total:999999,Principal:'Principal P'}}],'principal_soa',{principal:'Principal P'});
  assert.equal(soa.implemented,false);assert.equal(soa.rows.length,0);
  const recap=buildOperationReport(records,'freight_manifest',{reportType:'Freight Recapitulation',from:'2026-01-01',to:'2026-01-02',sailingDate:'2026-01-03'});
  assert.equal(recap.implemented,false);
});

test('maintenance list only uses explicit job-linked repair charges and leaves unknown tax-inclusive totals blank',()=>{
  const repairs=[{id:10,model:'repairs',values:{'NVOCC Job':'JOB-1',Currency:'USD',lines:{'Repair Job':[{Description:'Repair panel',Subtotal:25}]}}},{id:11,model:'repairs',values:{Currency:'USD',lines:{'Repair Job':[{Description:'Unlinked cost',Subtotal:500}]}}}];
  const report=buildOperationReport([...records,...repairs],'container_maintainance');
  assert.equal(report.total,1);
  assert.equal(report.rows[0]['Total Amount (Exl. Tax)'],25);
  assert.equal(report.rows[0]['Total Amount'],'');
  assert.equal(report.rows[0].Currency,'USD');
  assert.ok(report.warnings.some(w=>w.includes('without an explicit local job link')));
});

test('operation report pages and CSV include the full dataset, and UI keeps source options and safe links',async()=>{
  const jobs=Array.from({length:105},(_,i)=>job(i+1,'export_jobs',{'Job Date':'2026-01-01'}));
  const report=buildOperationReport(jobs,'operation',{reportType:'Job List',page:2});
  assert.equal(report.total,105);assert.equal(report.rows.length,25);
  assert.equal(operationReportCsv(buildOperationReport(jobs,'operation',{}, {paginate:false})).split('\r\n').length,106);
  const html=renderOperationReport({model:'operation_operation_report',report});
  assert.match(html,/Agreed Diff Report/);assert.match(html,/SOC/);assert.match(html,/Download local CSV/);assert.match(html,/operation-report-open/);
  let navigated;await operationReportAction('operation-report-open',{dataset:{model:'export_jobs',id:'81'}},{navigate(...args){navigated=args;}});assert.deepEqual(navigated,['export_jobs','81']);
});

test('CRO report filters released bookings by the selected voyage and date basis',async()=>{
  const booking=(id,state,values)=>({id,model:'bookings',number:`PB-${id}`,state,values});
  const source=[
    job(7,'export_jobs',{Vessel:'Vessel A','Voyage No':'007','Sailing Date':'2026-11-24'}),
    booking(1,'Approved',{Customer:'Dock C',Date:'2026-11-23','Service Job ID':7,lines:{'Vessel Details':[{Vessel:'Vessel A','Voyage Number':'007'},{Vessel:'Alternate','Voyage Number':'008'}],'Container Summary':[{Commodity:'Textiles'}],Parties:[{'Party Type':'Shipper',Party:'Local Shipper'}]}}),
    booking(2,'CRO Generated',{Customer:'Dock A',Date:'2026-11-23','CRO No':'LOCAL-CRO-2'}),
    booking(3,'Draft',{Customer:'Draft only',Date:'2026-11-23'})
  ];
  const report=buildOperationReport(source,'cro',{basedOn:'Sailing Date',vessel:'Vessel A',voyageNumber:'007',from:'2026-11-24',to:'2026-11-24',commodity:'Textiles',shipper:'Local Shipper'});
  assert.equal(report.total,1);
  assert.equal(report.rows[0]['CRO No'],'CRO-PB-1');
  assert.equal(buildOperationReport(source,'cro',{vessel:'Alternate',voyageNumber:'007'}).total,0);
  assert.equal(buildOperationReport(source,'cro',{vessel:'Alternate',basedOn:'Sailing Date',from:'2026-11-24'}).total,0);
  const customer=buildOperationReport(source,'cro',{reportType:'CRO - Customer Wise'});
  assert.deepEqual(customer.rows.map(row=>row.Customer),['Dock A','Dock C']);
  assert.match(operationReportCsv(customer),/LOCAL-CRO-2/);
  assert.match(renderOperationReport({model:'booking_reporting',report:customer}),/CRO - Customer Wise/);
  let closed;await operationReportAction('operation-report-close',{}, {model:'booking_reporting',navigate(model){closed=model;}});
  assert.equal(closed,'bookings');
});
