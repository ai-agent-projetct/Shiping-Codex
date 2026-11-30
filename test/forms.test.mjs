import test from 'node:test';
import assert from 'node:assert/strict';
import { renderForm, captureForm, formAction } from '../public/forms.mjs';
import { readFileSync } from 'node:fs';
const actualCatalog=JSON.parse(readFileSync(new URL('../public/catalog.json',import.meta.url),'utf8'));

const context=(overrides={})=>({model:'invoices',def:{title:'Invoices',required:['Customer'],states:['Draft','Posted'],sections:[{title:'Customer Invoice',fields:['Customer','Invoice Date']}],tables:[{title:'Invoice Lines',columns:['Product','Quantity','Price','Taxes','Subtotal']}],tabs:['Invoice Lines','Journal Items','Other Info']},record:{id:1,number:'INV-2026-1',state:'Draft',values:{}},draft:{Customer:'<script>alert(1)</script>',lines:{'Invoice Lines':[{Product:'Freight',Quantity:3,Price:'0.10','Tax %':5}]}},edit:true,user:{name:'Local User'},catalog:{choices:{}},...overrides});

test('form rendering escapes data, displays source metadata and computes draft totals',()=>{
  const html=renderForm(context());
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('aria-required="true"'));
  assert.ok(html.includes('data-total="Total">0.32 Rs.'));
  assert.ok(html.includes('data-total="Tax">0.02 Rs.'));
  assert.ok(html.includes('data-action="line-section"'));
  assert.ok(html.includes('data-column="Quantity"'));
});

test('read-only forms preserve values without editable inputs or row deletion',()=>{
  const ctx=context({edit:false});ctx.record.values={Customer:'Demo',Total:0.32,lines:{'Invoice Lines':[{Product:'Freight',Quantity:3,Price:0.1,Subtotal:0.3}]}};
  const html=renderForm(ctx);
  assert.ok(html.includes('Demo'));
  assert.ok(!html.includes('data-column="Quantity"'));
  assert.ok(!html.includes('data-action="line-remove"'));
});

test('uncaptured tab content is explicitly marked instead of inventing fields',()=>{
  const html=renderForm(context({tab:'Other Info'}));
  assert.ok(html.includes('not been fully inspected'));
  assert.ok(html.includes('aria-selected="true" class="active" data-action="form-tab" data-tab="Other Info"'));
});

test('live master records populate relation suggestions without raw markup',()=>{
  const ctx=context({refs:{contacts:[{id:5,number:'CONTACT-5',values:{Name:'Demo & Sons'}}]}});
  const html=renderForm(ctx);assert.ok(html.includes('<option value="Demo &amp; Sons">'));
});

test('capturing visible inputs preserves hidden tab data and normalizes local tax percentages',()=>{
  const original=globalThis.document;
  const ctx=context();ctx.draft['Terms & Conditions']='Retain the hidden tab';
  globalThis.document={querySelector:()=>({dataset:{model:'invoices'},querySelectorAll:selector=>selector==='[data-field]' ? [{dataset:{field:'Customer'},type:'text',value:'Changed Customer'}] : [{dataset:{table:'Invoice Lines',row:'0',column:'Taxes'},type:'number',value:'5'}]})};
  try {
    captureForm(ctx);
    assert.equal(ctx.draft.Customer,'Changed Customer');
    assert.equal(ctx.draft['Terms & Conditions'],'Retain the hidden tab');
    assert.equal(ctx.draft.lines['Invoice Lines'][0]['Tax %'],5);
    assert.equal(ctx.draft.lines['Invoice Lines'][0].Product,'Freight');
  } finally {globalThis.document=original;}
});

test('row actions update only the selected table and preserve draft notes',async()=>{
  const original=globalThis.document;globalThis.document={querySelector:()=>null};
  const ctx=context({render:()=>{}});ctx.draft.Remarks='Do not lose this';
  try {
    await formAction('line-add',{dataset:{table:'Invoice Lines'}},ctx);
    assert.equal(ctx.draft.lines['Invoice Lines'].length,2);
    assert.equal(ctx.draft.lines['Invoice Lines'][1].Quantity,1);
    await formAction('line-remove',{dataset:{table:'Invoice Lines',row:'0'}},ctx);
    assert.equal(ctx.draft.lines['Invoice Lines'].length,1);
    assert.equal(ctx.draft.Remarks,'Do not lose this');
    assert.equal(await formAction('unknown',{dataset:{}},ctx),false);
  } finally {globalThis.document=original;}
});

test('uploading an attachment does not discard unsaved form edits',async()=>{
  const original=globalThis.document;globalThis.document={querySelector:()=>null};
  let sent;
  const ctx=context({render:()=>{},notify:()=>{},api:async(path,method,body)=>{sent={path,method,body};},refresh:async()=>{ctx.edit=false;ctx.draft={};}});
  const draft=structuredClone(ctx.draft);
  try {
    await formAction('attachment-upload',{files:[new File(['%PDF-1.7\n%%EOF'],'test.pdf',{type:'application/pdf'})]},ctx);
    assert.equal(sent.path,'/api/records/invoices/1/attachments');
    assert.equal(sent.body.type,'application/pdf');
    assert.equal(atob(sent.body.data),'%PDF-1.7\n%%EOF');
    assert.equal(ctx.edit,true);
    assert.deepEqual(ctx.draft,draft);
  } finally {globalThis.document=original;}
});

test('actual source states expose conversion and direct actions only on saved unlocked records',()=>{
  const ctx=context({model:'bookings',def:actualCatalog.models.bookings,catalog:actualCatalog,edit:false,record:{id:20,number:'PB-20',state:'Approved',values:{}}});
  assert.ok(renderForm(ctx).includes('data-action="convert"'));
  ctx.edit=true;assert.ok(!renderForm(ctx).includes('data-action="convert"'));assert.ok(!renderForm(ctx).includes('data-action="status"'));
  ctx.edit=false;ctx.record.archived=true;assert.ok(!renderForm(ctx).includes('data-action="convert"'));assert.ok(!renderForm(ctx).includes('data-action="status"'));
  ctx.record.archived=false;ctx.record.values['Service Job ID']=55;assert.ok(!renderForm(ctx).includes('data-action="convert"'));assert.ok(renderForm(ctx).includes('data-id="55"'));
  for(const [model,state,target,label] of [['invoices','Draft','Posted','Confirm'],['maintenance','NEW REQUEST','IN PROGRESS','Start'],['repairs','NEW REQUEST','TO APPROVE','Send For Approval'],['bookings','CRO Generated','To Approve','Send for Approval']]) {
    Object.assign(ctx,{model,def:actualCatalog.models[model],record:{id:20,number:'LOCAL-20',state,values:{}}});
    assert.ok(renderForm(ctx).includes(`data-action="status" data-state="${target}">${label}`));
  }
});

test('existing port and container masters become links on read-only job fields',()=>{
  const ctx=context({model:'export_jobs',def:actualCatalog.models.export_jobs,catalog:actualCatalog,edit:false,refs:{ports:[{id:8,values:{Code:'PKKHI','Port Name':'Karachi'}}],container_registry:[{id:9,values:{'Container Number':'DEMO1234567'}}]},record:{id:20,number:'JOB-20',state:'Created',values:{'Port Of Loading':'PKKHI',lines:{'Container Detail':[{Container:'DEMO1234567','Size/Type':'40HC'}]}}}});
  const html=renderForm(ctx);assert.ok(html.includes('data-model="ports" data-id="8"'));assert.ok(html.includes('data-model="container_registry" data-id="9"'));
});

test('captured master booleans use checkboxes and master TEU stays editable',()=>{
  const labels=['Is HAZ','Is Refrigerated','Is Oog Container','Is Vendor','Active','Is external Yard'];
  const ctx=context({model:'container_type',def:{title:'Container Type',sections:[{title:'Container Type',fields:[...labels,'TEU']}],tables:[],states:[]},draft:{Active:true,TEU:2}});
  const html=renderForm(ctx);
  for(const name of labels)assert.ok(html.includes(`type="checkbox" data-field="${name}"`));
  assert.ok(html.includes('type="number" data-field="TEU"'));
});

test('every captured export tab renders its source fields and modal line controls',()=>{
  const ctx=context({model:'export_jobs',def:actualCatalog.models.export_jobs,catalog:actualCatalog,record:null,draft:{},edit:true});
  for(const [tab,content] of Object.entries(ctx.def.tabContent)) {
    ctx.tab=tab;const html=renderForm(ctx);
    for(const name of content.fields || [])assert.ok(html.includes(`data-field="${name.replaceAll('&','&amp;')}"`),`${tab}: ${name}`);
    assert.ok(!html.includes('This source tab has not been fully inspected'),tab);
    for(const name of content.tables || [])if(ctx.def.tables.find(table=>table.title===name)?.dialogFields)assert.ok(html.includes(`data-action="child-add" data-table="${name.replaceAll('&','&amp;')}"`));
  }
  assert.equal(ctx.draft.Responsible,'Local User');
  assert.equal(ctx.draft['Transport Mode'],'[SEA] Sea Freight');
});

test('child dialog commits only on Save and preserves existing hidden routing fields',async()=>{
  const original=globalThis.document;globalThis.document={querySelector:()=>null};
  let modal;
  const ctx=context({model:'export_jobs',def:actualCatalog.models.export_jobs,catalog:actualCatalog,record:null,draft:{lines:{Routing:[{Routing:'Old','OBL Number':'PRESERVE'}]}},edit:true,render:()=>{},modal:(...args)=>{modal=args;}});
  try {
    await formAction('child-add',{dataset:{table:'Routing'}},ctx);
    assert.equal(ctx.draft.lines.Routing.length,1);
    assert.equal(modal[3],'Save & Close');
    assert.ok(modal[1].includes('data-childfield="Empty Container"'));
    await modal[2]({querySelectorAll:()=>[{dataset:{childfield:'Routing'},type:'text',value:'Sea leg'},{dataset:{childfield:'Empty Container'},type:'checkbox',checked:true}]});
    assert.equal(ctx.draft.lines.Routing.length,2);assert.equal(ctx.draft.lines.Routing[1]['Empty Container'],true);
    await formAction('child-edit',{dataset:{table:'Routing',row:'0'}},ctx);
    await modal[2]({querySelectorAll:()=>[{dataset:{childfield:'Routing'},type:'text',value:'Updated leg'}]});
    assert.equal(ctx.draft.lines.Routing[0]['OBL Number'],'PRESERVE');
    assert.equal(ctx.draft.lines.Routing[0].Routing,'Updated leg');
    ctx.edit=false;await formAction('child-edit',{dataset:{table:'Routing',row:'0'}},ctx);assert.equal(modal[2],null);
  } finally {globalThis.document=original;}
});
