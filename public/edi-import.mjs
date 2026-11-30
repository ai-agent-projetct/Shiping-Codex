import { escape as esc } from './logic.mjs';

export const isDocumentImport=model=>['edi','json_spec_importer'].includes(model);
const pathFor=model=>model==='edi'?'/api/edi':'/api/json-specifications';
export const loadDocumentImport=ctx=>ctx.model==='edi'?ctx.api('/api/edi/options'):Promise.resolve({templates:[]});
const button=(action,label,extra='')=>`<button type="button" data-action="document-import-${action}" ${extra}>${label}</button>`;

export function renderDocumentImport(ctx) {
  const edi=ctx.model==='edi',templates=ctx.documentImport?.templates || [];
  const preview=ctx.documentPreview,result=ctx.documentImportResult;
  const control=edi?`<div class="field"><label for="document-template">EDI Template</label><select id="document-template">
    <option value="">Select an active XML template</option>${templates.map(row=>`<option value="${row.id}" ${row.id===preview?.request.templateId?'selected':''}>${esc(row.name)} · ${esc(row.code)}</option>`).join('')}</select></div>`:'';
  const details=preview?preview.rows.map(row=>{
    const {lines,...values}=row.values;
    return `<tr><td>${esc(row.key)}</td><td>${row.existing?'Already imported':'Ready'}</td><td><details><summary>View values</summary><dl>${Object.entries(values).map(([name,value])=>`<dt>${esc(name)}</dt><dd>${esc(value)}</dd>`).join('')}${Object.entries(lines || {}).map(([name,items])=>`<dt>${esc(name)}</dt><dd>${items.length} rows</dd>`).join('')}</dl></details></td></tr>`;
  }).join(''):'';
  const fields=`
    <div class="field-grid"><div class="field"><label for="document-file">${edi?'EDI File':'Json Exported File'}</label>
    <div>${edi?'<label class="edi-file-button primary" for="document-file">Upload your file</label><output class="edi-file-name" for="document-file"></output>':''}
    <input type="file" id="document-file" accept="${edi?'.xml,text/xml,application/xml':'.json,application/json'}"></div></div>${control}</div>`;
  const actions=button('preview','Validate',`class="primary" ${edi&&!templates.length?'disabled':''}`)+button('cancel','Cancel');
  const results=`
    ${preview?`<h2>Validation result</h2><p>${esc(preview.file)} · ${preview.total-preview.duplicates} ready · ${preview.duplicates} already imported · showing ${preview.rows.length} of ${preview.total}</p>
      <div class="lines-wrap"><table class="record-table"><thead><tr><th scope="col">Record</th><th scope="col">Status</th><th scope="col">Mapped values</th></tr></thead><tbody>${details}</tbody></table></div>
      ${button('apply','Import records',`class="primary" ${preview.total===preview.duplicates?'disabled':''}`)}`:''}
    ${result?`<h2>Import complete</h2><p role="status">${result.records.length} imported · ${result.skipped} already imported</p>
      <ul>${result.records.map(row=>`<li>${button('open',esc(row.number),`class="link" data-id="${row.id}"`)}</li>`).join('')}</ul>`:''}`;
  if(edi)return `<dialog class="edi-dialog" aria-labelledby="edi-title"><header><h2 id="edi-title">Import EDI</h2>${button('cancel','×','aria-label="Close"')}</header>
    <div class="dialog-body">${fields}${!templates.length?'<p>Create and activate an <a href="#/administration/edi_template">EDI template</a> before validating a file.</p>':''}${results}<div class="error" role="alert" hidden></div></div>
    <footer>${actions}</footer></dialog>`;
  return `<section class="coverage" style="max-width:none;margin:16px"><p>Upload a UTF-8 JSON file containing a specification or an array of specifications.</p>${fields}
    <div class="line-tools">${actions}<a href="#/administration/product_json_specifications">Product JSON Specifications</a></div>${results}</section>`;
}

export async function documentImportAction(action,element,ctx) {
  if(!action.startsWith('document-import-')||!isDocumentImport(ctx.model))return false;
  const edi=ctx.model==='edi',key=action.slice('document-import-'.length),path=pathFor(ctx.model);
  const input=document.querySelector('#document-file');
  const templateId=()=>Number(document.querySelector('#document-template')?.value);
  if(key==='preview'){
    const file=input?.files[0];
    if(!file||file.size>1024*1024)throw Error('Choose a UTF-8 document up to 1 MB.');
    const contents=await file.text();
    let request={json:contents};
    if(edi){
      const template=ctx.documentImport.templates.find(row=>row.id===templateId());
      if(!template)throw Error('Select an active EDI template.');
      request={xml:contents,templateId:template.id,templateVersion:template.version};
    }
    const preview=await ctx.api(path+'/preview','POST',request);
    ctx.documentPreview={...preview,file:file.name,request};
    ctx.documentImportResult=null;
  }
  if(key==='apply'){
    const preview=ctx.documentPreview;
    if(!preview||input?.files.length||edi&&preview.request.templateId!==templateId())throw Error('Validate again after selecting a file or template.');
    ctx.documentImportResult=await ctx.api(path+'/import','POST',preview.request);
    ctx.documentPreview=null;
  }
  if(key==='open'){
    ctx.navigate(ctx.documentImportResult.model,Number(element.dataset.id));
    return true;
  }
  if(key==='cancel'){
    ctx.documentPreview=null;ctx.documentImportResult=null;
    if(edi){
      if(ctx.ediReturnHash) location.hash=ctx.ediReturnHash;
      else ctx.navigate('export_jobs');
      return true;
    }
  }
  ctx.render();
  return true;
}
