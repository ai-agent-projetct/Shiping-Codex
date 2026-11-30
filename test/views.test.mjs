import test from 'node:test';
import assert from 'node:assert/strict';
import { renderCollection, collectionAction } from '../public/views.mjs';

test('job group rows start collapsed and preserve optional columns when opened', () => {
  const ctx={
    model:'export_jobs',def:{view:'list',columns:['Job ID','State']},group:'State',records:[],
    optionalColumns:['Voyage Number'],jobGroups:[{value:'Created',count:2}],jobGroupPages:new Map()
  };
  const collapsed=renderCollection(ctx);
  assert.match(collapsed,/aria-expanded="false"[^>]*>.*Created \(2\)/);
  assert.match(collapsed,/aria-label="Sort by Voyage Number"/);
  assert.doesNotMatch(collapsed,/Next group page/);

  ctx.jobGroupPages.set('Created',{total:2,page:1,limit:1,records:[
    {id:9,number:'DEMO JOB',model:'export_jobs',state:'Created',values:{'Voyage No':'001'}}
  ]});
  const expanded=renderCollection(ctx);
  assert.match(expanded,/aria-expanded="true"/);
  assert.match(expanded,/aria-label="Next group page"/);
  assert.match(expanded,/<td>001<\/td>/);
});

test('inline list edits persist booleans and supply the record version', async () => {
  let saved, refreshed=false;
  const ctx = {
    model:'status_change_reasons',def:{title:'Reasons',view:'list',inlineEdit:true,columns:['Reasons','Active'],fieldTypes:{Active:'boolean'}},
    records:[{id:8,number:'R8',version:4,values:{Reasons:'Original',Active:true}}],
    render(){},notify(){},async refresh(){refreshed=true;},
    async api(path, method, body){saved={path,method,body};return {number:'R8'};}
  };
  await collectionAction('collection-inline-edit',{dataset:{id:'8'}},ctx);
  assert.match(renderCollection(ctx),/data-inline-editor/);
  await collectionAction('collection-inline-value',{dataset:{field:'Active'},type:'checkbox',checked:false},ctx);
  assert.equal(ctx.inlineEdit.values.Active,false);
  const fields=[{dataset:{field:'Reasons'},type:'text',value:'Changed <reason>'},{dataset:{field:'Active'},type:'checkbox',checked:false}];
  await collectionAction('collection-inline-save',{dataset:{},closest(){return {querySelectorAll(){return fields;}};}},ctx);
  assert.deepEqual(saved,{path:'/api/records/status_change_reasons/8',method:'PUT',body:{values:{Reasons:'Changed <reason>',Active:false},version:4}});
  assert.equal(ctx.inlineEdit,null);
  assert.ok(refreshed);
});

test('starting another inline edit does not drop unsaved changes', async () => {
  let message='';
  const ctx={model:'reasons',inlineEdit:{model:'reasons',values:{Reasons:'Unsaved'}},notify(value){message=value;}};
  await collectionAction('collection-inline-new',{dataset:{}},ctx);
  assert.equal(ctx.inlineEdit.values.Reasons,'Unsaved');
  assert.match(message,/Save or discard/);
});
