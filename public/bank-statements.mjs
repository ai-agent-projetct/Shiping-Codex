import { escape as esc, money } from './logic.mjs';

export const isBankStatementScreen=model=>['import_statement','reconciliation'].includes(model);
const button=(action,label,attributes='')=>`<button type="button" data-action="bank-${action}" ${attributes}>${label}</button>`;
const endpoint='/api/bank-statements';

export function loadBankStatementScreen(ctx) {
  return ctx.api(ctx.model==='import_statement'?`${endpoint}/options`:`${endpoint}/lines?page=${ctx.bankPage || 1}&matched=${ctx.bankMatched?1:0}`);
}

function statementTable(rows,controls) {
  return `<div class="lines-wrap"><table class="record-table"><thead><tr>${['Date','Journal','Transaction ID','Description','Reference','Amount','Currency','Actions'].map(label=>`<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>
    ${rows.map(row=>`<tr><td>${esc(row.date)}</td><td>${esc(row.journal)}</td><td>${esc(row.external_id)}</td><td>${esc(row.description)}</td><td>${esc(row.reference)}</td><td class="right">${esc(money(row.cents/100))}</td><td>${esc(row.currency)}</td><td>${controls(row)}</td></tr>`).join('') || '<tr><td colspan="8">No transactions to display.</td></tr>'}
  </tbody></table></div>`;
}

export function renderBankStatementScreen(ctx) {
  const data=ctx.bankScreen;
  if(ctx.model==='import_statement') {
    const options=(rows,id,label)=>rows.map(row=>`<option value="${row.id}" ${row.id===id?'selected':''}>${esc(label(row))}</option>`).join('');
    const preview=ctx.bankPreview;
    const disabled=!data.journals.length||!data.mappings.length;
    return `<section class="coverage" style="max-width:none;margin:16px"><h2>Import Bank Statement File</h2><p>Upload a UTF-8 delimited file. Use a signed amount, where positive means money received, or map your statement’s debit and credit columns. The file needs a unique transaction ID per row.</p>
      <div data-bank-upload class="field-grid">
        <div class="field"><label for="bank-journal">Bank journal</label><select id="bank-journal"><option value="">Select a journal</option>${options(data.journals,preview?.request.journalId,r=>[r.name,r.currency,r.company].filter(Boolean).join(' · '))}</select></div>
        <div class="field"><label for="bank-mapping">Statement sheet mapping</label><select id="bank-mapping"><option value="">Select a mapping</option>${options(data.mappings,preview?.request.mappingId,r=>r.name)}</select></div>
        <div class="field"><label for="bank-file">Upload your file</label><input type="file" id="bank-file" accept=".csv,.txt,.tsv,text/csv,text/plain"></div>
        <div class="line-tools">${button('preview','Preview statement',`class="primary" ${disabled?'disabled':''}`)}</div>
      </div>
      ${disabled?'<p>Create a Bank journal with a currency and a Statement Sheet Mapping in Accounting → Configuration.</p>':''}
      ${ctx.bankImportResult?`<p role="status">${ctx.bankImportResult.imported} imported, ${ctx.bankImportResult.skipped} already imported.</p><a href="#/accounting/reconciliation">Open Reconciliation</a>`:''}
      ${preview?`<p>${esc(preview.file)} · ${preview.total-preview.duplicates} new · ${preview.duplicates} already imported · showing ${preview.rows.length} of ${preview.total}</p>${statementTable(preview.rows,row=>row.duplicate?'Already imported':'Ready')}${button('import','Import and View','class="primary"')}`:'<p class="muted">Preview the rows before saving them to Reconciliation.</p>'}
    </section>`;
  }
  const match=ctx.bankMatch;
  return `<section class="coverage" style="max-width:none;margin:16px"><h2>Reconcile bank transactions</h2><p>Match each statement amount to an existing posted bank line in the same journal and currency.</p><div class="line-tools">
    ${button('unmatched','Unmatched',`aria-pressed="${!ctx.bankMatched}"`)}${button('matched','Matched',`aria-pressed="${!!ctx.bankMatched}"`)}<a href="#/accounting/import_statement">Import Statement</a></div></section>
    ${statementTable(data.rows,row=>row.record_id?`<div class="bank-match-actions">${button('record',esc(row.number),`class="link" data-id="${row.record_id}" data-model="${esc(row.model)}"`)}${button('undo','Undo match',`data-id="${row.id}" data-record="${row.record_id}" data-index="${row.line_index}"`)}</div>`:button('find','Find match',`data-id="${row.id}"`))}
    ${match?`<section class="coverage" style="max-width:none;margin:16px"><h2>Matching posted lines</h2>${match.candidates.length?`<ul>${match.candidates.map((row,index)=>`<li>${esc([row.date,row.number,row.account].filter(Boolean).join(' · '))} ${button('match','Reconcile',`data-choice="${index}"`)}</li>`).join('')}</ul>`:'<p>No posted bank line has the same amount in this journal and currency.</p>'}${button('close','Close')}</section>`:''}
    <div class="calendar-controls"><span>${data.total} ${data.total===1?'transaction':'transactions'}</span>${button('previous','Previous',data.page<=1?'disabled':'')}${button('next','Next',data.page*50>=data.total?'disabled':'')}</div>`;
}

export async function bankStatementAction(action,element,ctx) {
  if(!action.startsWith('bank-')||!isBankStatementScreen(ctx.model))return false;
  if(action==='bank-preview') {
    const controls=element.closest('[data-bank-upload]');
    const file=controls.querySelector('#bank-file').files[0];
    const selected=(key,rows)=>rows.find(row=>row.id===Number(controls.querySelector(key).value));
    const journal=selected('#bank-journal',ctx.bankScreen.journals), mapping=selected('#bank-mapping',ctx.bankScreen.mappings);
    if(!file||file.size>1024*1024||!journal||!mapping)throw Error('Choose a Bank journal, a mapping and a file up to 1 MB.');
    const request={journalId:journal.id,journalVersion:journal.version,mappingId:mapping.id,mappingVersion:mapping.version,csv:await file.text()};
    ctx.bankPreview={...await ctx.api(`${endpoint}/preview`,'POST',request),file:file.name,request};
    ctx.bankImportResult=null;
  }
  if(action==='bank-import') {
    if(!ctx.bankPreview)throw Error('Preview a statement first.');
    const journal=Number(document.querySelector('#bank-journal').value),mapping=Number(document.querySelector('#bank-mapping').value);
    if(journal!==ctx.bankPreview.request.journalId||mapping!==ctx.bankPreview.request.mappingId||document.querySelector('#bank-file').files.length)throw Error('Preview again after changing import settings or the file.');
    ctx.bankImportResult=await ctx.api(`${endpoint}/import`,'POST',ctx.bankPreview.request);
    ctx.bankPreview=null;
  }
  const {id,choice,index,model,record}=element.dataset;
  if(action==='bank-record'){await ctx.navigate(model,Number(id));return true;}
  if(action==='bank-find')ctx.bankMatch={id,...await ctx.api(`${endpoint}/lines/${id}/candidates`)};
  if(action==='bank-close')ctx.bankMatch=null;
  if(action==='bank-match') {
    const {recordId,index:lineIndex,version}=ctx.bankMatch.candidates[Number(choice)];
    await ctx.api(`${endpoint}/lines/${ctx.bankMatch.id}/match`,'POST',{recordId,index:lineIndex,version});
    ctx.notify('Bank transaction reconciled.');
  }
  if(action==='bank-undo'){await ctx.api(`${endpoint}/lines/${id}/undo`,'POST',{recordId:Number(record),index:Number(index)});ctx.notify('Match removed.');}
  if(['bank-match','bank-undo','bank-previous','bank-next','bank-matched','bank-unmatched'].includes(action)) {
    ctx.bankMatch=null;
    if(['bank-matched','bank-unmatched'].includes(action)){ctx.bankMatched=action==='bank-matched';ctx.bankPage=1;}
    if(action==='bank-previous')ctx.bankPage=Math.max(1,ctx.bankScreen.page-1);
    if(action==='bank-next')ctx.bankPage=ctx.bankScreen.page+1;
    ctx.bankScreen=await loadBankStatementScreen(ctx);
    if(!ctx.bankScreen.rows.length&&ctx.bankScreen.page>1){ctx.bankPage=ctx.bankScreen.page-1;ctx.bankScreen=await loadBankStatementScreen(ctx);}
  }
  ctx.render();return true;
}
