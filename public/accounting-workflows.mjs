import { escape as esc, money } from './logic.mjs';

const paymentDocs=['invoices','bills'];
const actionButton=(action,label)=>`<button type="button" data-action="ledger-${action}">${label}</button>`;
const canRun=ctx=>!ctx.edit&&ctx.record&&!ctx.record.archived;
const today=()=>new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);
const fields=(key,label,type='text',extra='')=>`<label for="ledger-${key}">${label}</label><input id="ledger-${key}" name="${key}" type="${type}" required ${extra}>`;
const dateField=(label,value=today())=>fields('date',label,'date',`value="${esc(value)}"`);
const amount=(label,value)=>fields('amount',label,'number',`min="0.01" step="0.01" value="${esc(value)}"`);
function bankSelect(ctx) {
  const values=ctx.record.values;
  const rows=(ctx.refs?.journals || []).filter(row=>row.values.Type==='Bank'&&(!values.Company||row.values.Company===values.Company)&&row.values.Currency===values.Currency);
  return `<label for="ledger-journal">Bank journal</label><select id="ledger-journal" name="journal" required><option value="">Select a Bank journal</option>${rows.map(row=>`<option value="${row.id}">${esc(row.values['Journal Name'])}</option>`).join('')}</select>`;
}
export function ledgerWorkflowActions(ctx) {
  if(!canRun(ctx))return '';
  const {model,record}=ctx;
  const v=record.values;
  if(paymentDocs.includes(model)&&record.state==='Posted'&&v['Available for PDC']>0)return actionButton('register-pdc','Register PDC');
  if(model==='automatic_transfer')return record.state==='Disabled'?actionButton('activate','Activate'):actionButton('disable','Disable')+actionButton('generate','Generate Journal Draft');
  if(model==='security_deposit') {
    if(record.state==='Draft')return actionButton('confirm','Confirm');
    if(record.state==='Confirmed')return actionButton('clear','Mark Cleared');
    if(record.state!=='Posted')return '';
    return (!v['Deposit in Bank Date']&&v['Deposit Type']==='Receive'&&(ctx.refs?.journals || []).some(row=>row.id===v['Current Journal ID']&&row.values.Type==='Cash')?actionButton('transfer-to-bank','Transfer to Bank'):'')+actionButton('refund','Refund');
  }
  if(model==='pdc_payments') {
    if(record.state==='Registered')return actionButton('deposit','Mark Deposited')+actionButton('return','Mark Returned');
    if(record.state==='Deposited')return actionButton('clear','Mark Cleared')+actionButton('bounce','Mark Bounced');
  }
  if(model==='principal_soa_summary'&&record.state==='Draft')return actionButton('generate','Generate Summary');
  return '';
}
export function ledgerWorkflowDetail(ctx) {
  const r=ctx.record,values=r?.values;
  if(!values)return '';
  const link=(model,id,label)=>id?`<button class="link" type="button" data-action="form-related" data-model="${esc(model)}" data-id="${esc(id)}">${esc(label)}</button>`:'';
  if(r.model==='security_deposit'&&values['Journal Entries']?.length)return `<section><h2 class="section-title">Journal Entries</h2><div class="line-tools">${values['Journal Entries'].map(row=>link('journal_entries',row.id,`${row.operation} · ${row.number}`)).join('')}</div></section>`;
  if(r.model==='pdc_payments')return `<div class="line-tools">${link(values['Invoice Model'],values['Invoice ID'],values.Invoice)}${link(values['Payment Model'],values['Payment ID'],values.Payment)}</div>`;
  if(r.model==='principal_soa_summary')return '<p class="notice">Totals use posted invoices and bills linked to the selected jobs and their principals. Margin, commission and detention require verified allocation rules.</p>';
  if(r.model==='automatic_transfer')return '<p class="notice">An active rule can generate a balanced journal draft for a selected period. Review the draft in Journal Entries before posting.</p>';
  if(paymentDocs.includes(r.model)&&r.state==='Posted')return `<div class="line-tools"><span>Payment status · ${esc(values['Payment Status'])}</span><span>Outstanding · ${esc(money(values['Outstanding Balance']))} ${esc(values.Currency)}</span></div>`;
  return '';
}

export async function ledgerWorkflowAction(action,ctx) {
  const key=action.slice('ledger-'.length),v=ctx.record.values;
  async function perform(form) {
    const values=form?Object.fromEntries(new FormData(form)):{};
    const result=await ctx.api(`/api/accounting-workflows/${ctx.model}/${ctx.record.id}/${key}`,'POST',{version:ctx.record.version,...values});
    if(result.related)ctx.navigate(result.related.model,result.related.id);
    else await ctx.refresh();
  }
  if(key==='register-pdc') {
    ctx.modal('Register post-dated cheque',dateField('Payment Date')+fields('chequeDate','Cheque Date','date')+fields('chequeNumber','Cheque Number','text','maxlength="100"')+
      bankSelect(ctx)+amount('Payment amount',v['Available for PDC']),perform,'Register');return;
  }
  if(key==='transfer-to-bank') {ctx.modal('Transfer to Bank',dateField('Transfer Date')+bankSelect(ctx),perform,'Record Transfer');return;}
  if(key==='refund') {ctx.modal('Refund Security Deposit',dateField('Refund Date')+amount('Refund Amount',v['Refundable Amount']),perform,'Record Refund');return;}
  if(key==='deposit'||key==='clear') {ctx.modal(key==='deposit'?'Mark Deposited':'Mark Cleared',dateField(key==='deposit'?'Deposit Date':'Clearing Date'),perform,key==='deposit'?'Mark Deposited':'Mark Cleared');return;}
  if(key==='generate'&&ctx.model==='automatic_transfer') {ctx.modal('Generate Journal Draft',dateField('Date in transfer period'),perform,'Generate');return;}
  if(key==='confirm') {ctx.modal('Confirm Security Deposit',v['Payment Method']==='Cheque'?'<p>Confirming registers the cheque for clearing.</p>':'<p>Confirming posts the deposit to the local ledger.</p>',perform,'Confirm');return;}
  await perform();
}
