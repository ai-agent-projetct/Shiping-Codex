import { escape as esc, money } from './logic.mjs';
import { integrationSpecs } from './integration-specs.mjs';

export const isIntegration=model=>model==='payment_acquirers'||Object.hasOwn(integrationSpecs,model);
const apiPath=(ctx,id='',action='')=>'/api/admin/'+ctx.model+[id,action].filter(Boolean).map(part=>'/'+encodeURIComponent(part)).join('');
const button=(name,label,id='',css='')=>`<button type="button" class="${css}" data-action="integration-${name}" data-id="${esc(id)}">${esc(label)}</button>`;
const inp=(label,name,type='text',value='',required=false)=>`<label for="integration-${esc(name)}">${esc(label)}</label><input id="integration-${esc(name)}" name="${esc(name)}" type="${type}" value="${esc(value)}" ${required?'required':''}>`;
const option=(key,label,value)=>`<option value="${esc(key)}" ${String(key)===String(value)?'selected':''}>${esc(label)}</option>`;
const table=(fields,rows)=>`<div class="lines-wrap"><table class="record-table"><thead><tr>${fields.map(field=>`<th scope="col">${esc(field)}</th>`).join('')}</tr></thead>
  <tbody>${rows.length?rows.map(row=>`<tr>${row.map(cell=>`<td>${cell}</td>`).join('')}</tr>`).join(''):`<tr><td colspan="${fields.length}">No records available!</td></tr>`}</tbody></table></div>`;

export function renderIntegration(ctx) {
  const data=ctx.adminData;
  if(ctx.model==='payment_acquirers'){
    return `<div class="admin-cards">${data.providers.map(provider=>`<section class="card admin-card"><div>
      <h3>${esc(provider.name)}</h3><p>${esc(provider.description)}</p>
      ${provider.supported?`<span class="badge ${provider.enabled?'green':''}">${provider.enabled?'Enabled':'Disabled'}</span><div class="line-tools">
      ${button('acquirer',provider.enabled?'Configuration':'Install',provider.id,'primary')}
      ${provider.enabled?button('transaction',provider.id==='wire'?'Payment instructions':'Run test',provider.id):''}</div>`:''}
      </div></section>`).join('')}</div>`+
      (data.tests.length?`<h2 class="section-title">Test transactions</h2>${table(['Reference','Invoice','Result','Amount','Currency'],data.tests.map(run=>[esc(run.id),esc(run.number),esc(run.status),esc(money(run.amount/100)),esc(run.currency)]))}`:'');
  }
  const spec=integrationSpecs[ctx.model],query=(ctx.adminQuery||'').toLowerCase(),primary=spec.columns.includes('Name')?'Name':'Description';
  const content=table([...spec.columns,'Actions'],data.records.filter(row=>spec.columns.some(field=>String(row.values[field] || '').toLowerCase().includes(query))).map(row=>[
    ...spec.columns.map(field=>field===primary?button('edit',row.values[field],row.id,'link'):esc(row.values[field] ?? (field==='Status'?'Not Confirmed':''))),
    (ctx.model==='email_templates'?button('preview','Preview',row.id)+button('queue','Queue email',row.id):button('test',ctx.model==='incoming_mail_servers'?'Test & Confirm':'Test Connection',row.id)+(ctx.model==='incoming_mail_servers'?button('fetch','Fetch Now',row.id):''))+button('archive','Archive',row.id)
  ]));
  const mail=data.mail.length?`<h2 class="section-title">Mail queue</h2>${table(['Subject','To','Status','Created','Action'],data.mail.map(row=>[
    button('read',row.subject,row.id,'link'),esc(row.recipient),esc(row.status),esc(row.created_at),
    ctx.model==='email_templates'&&row.mode==='smtp'&&row.status==='Queued'?button('send','Send',row.id):''
  ]))}`:'';
  return `<div class="admin-toolbar">${button('edit','Create','','primary')}<form data-admin-search role="search" class="searchbox">
    <input name="query" type="search" aria-label="Search for records" value="${esc(ctx.adminQuery || '')}" placeholder="Search..."><button>Search</button></form></div>`+content+mail;
}

function editConfiguration(ctx,current) {
  const specs=integrationSpecs[ctx.model],defaults=current?.values || {};
  const tabs=Object.entries(specs.tabs || {});
  const tabFields=new Set(tabs.flatMap(([,fields])=>fields));
  const renderField=(key,def)=>{
    const value=defaults[key] ?? def.default ?? '',id='integration-'+Object.keys(specs.fields).indexOf(key);
    const attrs=`id="${id}" name="${esc(key)}" ${def.required?'required':''}`;
    let options=def.choices?.map(choice=>({id:choice,label:choice}));
    if(key==='Applies to')options=ctx.adminData.models;
    if(key==='Outgoing Mail Server')options=ctx.adminData.servers;
    const label=`<label for="${id}">${esc(key)}</label>`;
    if(options)return label+`<select ${attrs}><option value=""></option>${options.map(choice=>option(choice.id,choice.label,value)).join('')}</select>`;
    if(def.type==='textarea')return label+`<textarea ${attrs} rows="6">${esc(value)}</textarea>`;
    if(def.type==='checkbox')return `<label for="${id}"><input ${attrs} type="checkbox" ${value?'checked':''}> ${esc(key)}</label>`;
    return label+`<input type="${def.type||'text'}" value="${esc(value)}" ${attrs}>`;
  };
  let formBody=Object.entries(specs.fields).filter(([key])=>!tabFields.has(key)).map(([key,def])=>renderField(key,def)).join('');
  if(tabs.length) {
    formBody+=`<div class="tabs" role="tablist">${tabs.map(([name],i)=>`<button type="button" role="tab" data-integration-tab="${i}" class="${i?'':'active'}" aria-selected="${i===0}">${esc(name)}</button>`).join('')}</div>`;
    formBody+=tabs.map(([name,fields],i)=>`<section data-integration-page="${i}" role="tabpanel" aria-label="${esc(name)}" ${i?'hidden':''}>${fields.map(key=>renderField(key,specs.fields[key])).join('')}
      ${name==='Dynamic Placeholder Generator'?inp('Field','placeholder-field')+inp('Placeholder Expression','placeholder-expression')+'<button type="button" data-integration-generate>Generate</button>':''}</section>`).join('');
  }
  ctx.modal(current?'Edit '+ctx.def.title:'New '+ctx.def.title,formBody,async(form)=>{
    const data=new FormData(form);
    const values=Object.fromEntries(Object.entries(specs.fields).map(([key,def])=>[key,def.type==='checkbox'?data.has(key):data.get(key)]));
    await ctx.api(apiPath(ctx,current?.id),current?'PUT':'POST',{values,version:current?.version});
    await ctx.refresh();
  });
  const dialog=document.querySelector('#dialog');
  for(const tab of dialog.querySelectorAll('[data-integration-tab]'))tab.onclick=()=>{
    for(const node of dialog.querySelectorAll('[data-integration-tab]')){
      node.classList.toggle('active',node===tab);
      node.setAttribute('aria-selected',String(node===tab));
    }
    for(const page of dialog.querySelectorAll('[data-integration-page]'))page.hidden=page.dataset.integrationPage!==tab.dataset.integrationTab;
  };
  const generate=dialog.querySelector('[data-integration-generate]');
  if(generate)generate.onclick=()=>{
    const field=dialog.querySelector('[name=placeholder-field]').value.trim();
    dialog.querySelector('[name=placeholder-expression]').value=field?'{{ object.'+field+' }}':'';
  };
}

export async function integrationUIAction(action,element,ctx) {
  const id=element.dataset.id,name=action.slice('integration-'.length),data=ctx.adminData;
  if(name==='read'){
    const mail=await ctx.api('/api/admin/local_mail/'+id);
    return ctx.modal(mail.subject || 'Email',`<p>${esc(mail.sender)} → ${esc(mail.recipient)}</p><p>${esc(mail.status)}</p><pre>${esc(mail.body)}</pre>${mail.attachment?`<p>Attachment ${esc(mail.attachment)}</p>`:''}`);
  }
  if(name==='send'){
    const mail=data.mail.find(row=>row.id===Number(id));
    if(!mail)throw Error('Message not found.');
    return ctx.modal('Send email',`<p>To ${esc(mail.recipient)}</p><p>${esc(mail.subject)}</p>`,async()=>{
      const result=await ctx.api('/api/admin/local_mail/'+mail.id+'/send','POST',{});
      await ctx.refresh();
      ctx.notify(result.status);
    },'Send email');
  }
  if(name==='acquirer'){
    const provider=data.providers.find(item=>item.id===id);
    ctx.modal(provider.name,`<label><input type="checkbox" name="enabled" checked> Enabled</label>
      <label for="instructions">Payment instructions</label><textarea name="instructions" id="instructions" rows="4">${esc(provider.instructions)}</textarea>`,
    async form=>{
      const values=new FormData(form);
      await ctx.api(apiPath(ctx,id,'configure'),'POST',{enabled:values.has('enabled'),instructions:values.get('instructions'),version:provider.version});
      await ctx.refresh();
    });
    return;
  }
  if(name==='transaction'){
    const wire=id==='wire',status=wire?'':'<label for="test-result">Test result</label><select id="test-result" name="status"><option>Authorized</option><option>Declined</option></select>';
    ctx.modal(wire?'Wire Transfer':'Test Payment',inp('Posted invoice number','invoice','text','',true)+status,async form=>{
      const result=await ctx.api(apiPath(ctx,id,wire?'instructions':'test'),'POST',Object.fromEntries(new FormData(form)));
      await ctx.refresh();
      ctx.modal(wire?'Payment instructions':'Test payment result',`<p>${esc(result.invoice || result.status)} · ${esc(money(result.amount))} ${esc(result.currency)}</p>${wire?`<pre>${esc(result.instructions)}</pre>`:''}`);
    },wire?'Show instructions':'Run test');
    return;
  }
  const row=data.records.find(item=>item.id===Number(id));
  if(name==='edit')return editConfiguration(ctx,row);
  if(!row)throw Error('Configuration not found.');
  if(name==='archive'){
    return ctx.modal('Archive configuration','<p>Archive this configuration?</p>',async()=>{
      await ctx.api(apiPath(ctx,id,'archive'),'POST',{version:row.version});
      await ctx.refresh();
    },'Archive');
  }
  if(name==='test'||name==='fetch'){
    const result=await ctx.api(apiPath(ctx,id,name),'POST',{version:row.version});
    await ctx.refresh();
    ctx.notify(name==='test'?'Mail server confirmed.':`${result.received} local messages received.`);
    return;
  }
  if(name==='preview'||name==='queue'){
    ctx.modal(name==='preview'?'Preview email':'Queue email',inp('Source record number','number'),async form=>{
      const result=await ctx.api(apiPath(ctx,id,name),'POST',{version:row.version,number:new FormData(form).get('number')});
      if(name==='preview')ctx.modal('Email preview',`<h3>${esc(result.subject)}</h3><p>${esc(result.to)}</p><pre>${esc(result.body)}</pre>${result.attachment?`<p>Attachment ${esc(result.attachment)}</p>`:''}`);
      else {await ctx.refresh();ctx.notify('Email added to the local queue.');}
    },name==='preview'?'Preview':'Queue');
  }
}
