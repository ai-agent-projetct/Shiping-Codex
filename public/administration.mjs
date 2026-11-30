import { escape as esc } from './logic.mjs';

const apiPath=ctx=>'/api/admin/'+ctx.model;
export const loadAdministration=ctx=>ctx.api(apiPath(ctx));
const button=(action,label,attrs='')=>`<button type="button" data-action="admin-${action}" ${attrs}>${esc(label)}</button>`;
const allowedLabel=allowed=>`<input type="checkbox" aria-label="Allowed for agency users" disabled ${allowed?'checked':''}>`;
const date=value=>value?new Date(value).toLocaleString():'';
const href=(module,model)=>`#/${encodeURIComponent(module)}/${encodeURIComponent(model)}`;
const textRow=(columns,rows)=>`<div class="lines-wrap"><table class="record-table">
  <thead><tr>${columns.map(col=>`<th scope="col">${esc(col)}</th>`).join('')}</tr></thead>
  <tbody>${rows.length?rows.map(row=>`<tr>${row.map(cell=>`<td>${cell}</td>`).join('')}</tr>`).join(''):`<tr><td colspan="${columns.length}">No records available!</td></tr>`}</tbody>
  </table></div>`;

const actions=(ctx,create='')=>`<div class="admin-toolbar">${create}<form data-admin-search role="search" class="searchbox">
  <input name="query" type="search" aria-label="Search for records" placeholder="Search..." value="${esc(ctx.adminQuery || '')}"><button>Search</button>
  </form></div>`;

function appCards(ctx,visible) {
  const apps=ctx.adminData.apps.filter(item=>visible(item.label));
  return actions(ctx)+`<div class="admin-cards">${apps.map(app=>`<section class="card admin-card">
    <img width="44" height="44" src="/assets/modules/${esc(app.id)}.png" alt="">
    <div><h3>${esc(app.label)}</h3><p>${app.items} menu destinations</p>
    <span class="badge ${app.installed?'green':''}">${app.installed?'Installed':'Available'}</span>
    <div class="line-tools">${app.installed?`<a class="export-btn" href="${href(app.id,app.destination)}">Open</a>`:''}
    ${button('app-info','Module Info',`data-id="${esc(app.id)}"`)}${app.optional?button('app-update',app.installed?'Disable':'Install',`data-id="${esc(app.id)}"`):''}</div></div></section>`).join('')}</div>`;
}

export function renderAdministration(ctx) {
  const data=ctx.adminData;
  const query=(ctx.adminQuery || '').toLowerCase();
  const visible=(...items)=>items.some(item=>String(item || '').toLowerCase().includes(query));
  if(ctx.model==='apps')return appCards(ctx,visible);
  if(ctx.model==='users')return actions(ctx,button('user','Create','class="primary"'))+textRow(['Name','Login','Language','Latest authentication','Company','Status'],
    data.users.filter(user=>visible(user.name,user.login,user.details['Default Company'])).map(user=>[
      button('user',user.name,`class="link" data-id="${user.id}"`),esc(user.login),esc(user.language),esc(date(user.latest)),esc(user.details['Default Company']),user.active?user.pending?'Invited':'Active':'Inactive'
    ]));
  if(ctx.model==='groups')return actions(ctx)+textRow(['Group Name','Allowed for Access','Users'],data.groups.filter(group=>visible(group.name)).map(group=>[
    button('group',group.name,`class="link" data-id="${esc(group.id)}"`),allowedLabel(true),esc(group.members)
  ]));
  if(ctx.model==='menu_items')return actions(ctx)+textRow(['Full Path','Allowed for Access'],
    data.rows.filter(row=>visible(row.path)).map(row=>[esc(row.path),allowedLabel(row.allowed)]));
  return actions(ctx)+textRow(['Model Description','Model','Allowed for Access'],data.rows.filter(row=>visible(row.description,row.key)).map(row=>[
    button('model',row.description,`class="link" data-id="${esc(row.key)}"`),esc(row.key),allowedLabel(row.allowed)
  ]));
}

function userDialog(ctx,current) {
  const detail=current?.details || {};
  const field=(id,label,value,type='text',required=false)=>`<label for="${id}">${esc(label)}</label><input id="${id}" name="${id}" type="${type}" value="${esc(value)}" ${required?'required':''}>`;
  const access=`<label for="role">Access Group</label><select name="role" id="role">${[...ctx.adminData.groups].reverse().map(group=>`<option value="${esc(group.id)}" ${group.id===current?.role?'selected':''}>${esc(group.name)}</option>`).join('')}</select>`;
  const extra=['Allowed Companies','Default Company','Department','Manager/Document Approver'];
  const content=field('name','Name',current?.name,'text',true)+field('login','Email Address',current?.login,'email',true)+field('language','Language',current?.language || 'English')+access+
    extra.map((name,i)=>field('profile-'+i,name,detail[name])).join('')+
    `<label><input type="checkbox" name="approval" ${detail['Is Approval Authority']?'checked':''}> Is Approval Authority</label>
     <label><input type="checkbox" name="active" ${current?.active===false?'':'checked'}> Active</label>`;
  ctx.modal(current?'Edit User':'New User',content,async form=>{
    const data=new FormData(form);
    const body={name:data.get('name'),login:data.get('login'),language:data.get('language'),role:data.get('role'),
      version:current?.version,active:data.has('active'),
      details:{...Object.fromEntries(extra.map((name,i)=>[name,data.get('profile-'+i)])),'Is Approval Authority':data.has('approval')}};
    const result=await ctx.api(apiPath(ctx)+(current?'/'+current.id:''),current?'PUT':'POST',body);
    await ctx.refresh();
    if(result.invitation) {
      const url=location.origin+'/#/activate/'+result.invitation;
      ctx.modal('User invitation',`<p>The invitation expires in 24 hours.</p><label for="user-invite">Activation link</label><input readonly id="user-invite" value="${esc(url)}">`);
    } else ctx.notify('User saved.');
  });
}

export async function administrationUIAction(name,element,ctx) {
  const id=element.dataset.id;
  if(name==='admin-user')return userDialog(ctx,ctx.adminData.users.find(user=>user.id===Number(id)));
  if(name==='admin-group'){
    const group=ctx.adminData.groups.find(item=>item.id===id);
    return ctx.modal(group.name,`<p>${esc(group.description)}</p><p>${group.members} active users</p>`);
  }
  if(name==='admin-model'){
    const model=ctx.adminData.rows.find(item=>item.key===id);
    return ctx.modal(model.description,`<p>${esc(model.key)}</p><ul>${model.fields.map(field=>`<li>${esc(field)}</li>`).join('')}</ul>`);
  }
  const app=ctx.adminData.apps.find(item=>item.id===id);
  if(!app)return;
  if(name==='admin-app-info')return ctx.modal(app.label,`<p>${app.items} menu destinations</p><p>${app.installed?'Installed':'Available'}</p>`);
  if(name==='admin-app-update')ctx.modal(app.installed?'Disable '+app.label:'Install '+app.label,`<p>${app.installed?'Hide this application from the workspace. Its saved records are retained.':'Enable this application in the workspace.'}</p>`,async()=>{
    await ctx.api(apiPath(ctx),'POST',{id,installed:!app.installed});
    await ctx.reloadCatalog();
  },app.installed?'Disable':'Install');
}

export function activationPage(root,token,api,login) {
  root.innerHTML=`<main class="login"><h2>Activate account</h2><form id="activation">
    <label for="activation-password">New password</label><input id="activation-password" name="password" autocomplete="new-password" type="password" minlength="12" maxlength="256" required>
    <label for="activation-confirmation">Confirm password</label><input id="activation-confirmation" name="confirmation" autocomplete="new-password" type="password" minlength="12" maxlength="256" required>
    <p class="error" role="alert" hidden></p><button class="primary">Activate</button></form></main>`;
  root.querySelector('form').onsubmit=async event=>{
    event.preventDefault();
    const form=event.currentTarget,data=new FormData(form),error=form.querySelector('.error');
    const submit=form.querySelector('button');
    submit.disabled=true;
    try {
      if(data.get('password')!==data.get('confirmation'))throw Error('The passwords must match.');
      await api('/api/activate-account','POST',{token,password:data.get('password')});
      history.replaceState(null,'',location.pathname);
      login();
    } catch(reason) {error.hidden=false;error.textContent=reason.message;}
    finally {submit.disabled=false;}
  };
}
