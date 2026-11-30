import { escape as esc } from './logic.mjs';

const today=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
const recordKey=ctx=>`${ctx.model}:${ctx.record?.id||'new'}`;
const recordRef=ctx=>({model:ctx.model,id:ctx.record.id});
const recordPath=ctx=>`/api/communication/records/${ctx.model}/${ctx.record.id}`;
const button=(action,label,attrs='')=>`<button type="button" data-action="${action}" ${attrs}>${label}</button>`;
const currentThread=ctx=>ctx.recordCommunication?.recordId===ctx.record?.id&&ctx.recordCommunication?.model===ctx.model?ctx.recordCommunication:null;
const stamp=value=>value?new Date(value).toLocaleString():'';
function draftKey(ctx,target){return `cargo-draft:${ctx.user?.id||ctx.user?.email||'local'}:${target}`;}
function getDraft(ctx,target){const key=draftKey(ctx,target);try{return localStorage.getItem(key)||ctx.communicationDrafts?.[key]||'';}catch{return ctx.communicationDrafts?.[key]||'';}}
function setDraft(ctx,target,value){const key=draftKey(ctx,target);ctx.communicationDrafts ||= {};ctx.communicationDrafts[key]=value;try{if(value)localStorage.setItem(key,value);else localStorage.removeItem(key);}catch{}}
export function captureCommunicationDraft(ctx){if(typeof document==='undefined')return;for(const textarea of document.querySelectorAll('textarea[data-communication-draft]'))setDraft(ctx,textarea.dataset.communicationDraft,textarea.value);}
export const loadCommunicationSummary=ctx=>ctx.api(`/api/communication/summary?today=${today()}`);
export async function loadRecordCommunication(ctx){return {...await ctx.api(recordPath(ctx)),recordId:ctx.record.id,model:ctx.model};}
export async function loadDiscuss(ctx){
  const {channels}=await ctx.api('/api/communication/channels');
  const channelId=channels.some(c=>c.id===Number(ctx.commChannelId))?Number(ctx.commChannelId):null;
  const query=new URLSearchParams(channelId?{channelId,page:ctx.commPage||1}:{box:(ctx.discussTab||'Inbox').toLowerCase(),page:ctx.commPage||1});
  return {channels,...await ctx.api('/api/communication/messages?'+query),channelId};
}
async function refreshSummary(ctx){ctx.communicationSummary=await loadCommunicationSummary(ctx);}
async function refreshDiscuss(ctx){ctx.communication=await loadDiscuss(ctx);await refreshSummary(ctx);ctx.render();}
async function refreshRecord(ctx){const [data,log]=await Promise.all([loadRecordCommunication(ctx),ctx.api(`/api/records/${ctx.model}/${ctx.record.id}/activity`)]);ctx.recordCommunication=data;ctx.activity=log.activity;await refreshSummary(ctx);ctx.render();}
function composer(ctx,target,action,label){return `<section style="padding:12px;border:1px solid #ddd;background:white"><label for="communication-body"><strong>${esc(label)}</strong></label><textarea id="communication-body" data-action="comm-draft" data-communication-draft="${esc(target)}" aria-label="${esc(label)}" rows="4">${esc(getDraft(ctx,target))}</textarea><div class="line-tools">${button(action,action==='comm-send-note'?'Log note':'Send locally',`data-target="${esc(target)}" class="primary"`)}${button('comm-hide-draft','Hide draft',`data-target="${esc(target)}"`)}${button('comm-clear-draft','Discard draft',`data-target="${esc(target)}"`)}</div><small class="muted">Local app only. No email, SMS or external message is sent. Hidden drafts are kept.</small></section>`;}
function messageView(ctx,message){return `<article class="activity"><span class="avatar">${esc(ctx.user.name[0])}</span><div style="flex:1"><strong>${esc(ctx.user.name)}</strong> <small>${esc(stamp(message.createdAt))} · ${message.channel?'#'+esc(message.channel):esc(message.recordNumber||'Local record')} · Local message</small><p>${esc(message.body)}</p><div class="line-tools">${button('comm-star',message.starred?'Unstar':'Star',`data-id="${message.id}" data-version="${message.version}" data-value="${!message.starred}" aria-pressed="${message.starred}"`)}${button('comm-read',message.read?'Mark unread':'Mark read',`data-id="${message.id}" data-version="${message.version}" data-value="${!message.read}"`)}${message.recordId?button('comm-open-record','Open record',`data-model="${esc(message.model)}" data-id="${message.recordId}"`):''}</div></div></article>`;}
export function renderDiscussCommunication(ctx){
  const data=ctx.communication||{channels:[],messages:[],total:0,page:1,limit:80},summary=ctx.communicationSummary||{};
  const active=ctx.discussTab||'Inbox',selected=data.channels.find(c=>c.id===data.channelId),title=selected?selected.kind==='personal'?'My notes (local)':'# '+selected.name:active;
  const nav=data.channels.filter(c=>c.kind==='channel').map(c=>button('comm-channel','# '+esc(c.name),`data-id="${c.id}" class="link" style="display:block;text-align:left;width:100%"`)).join('');
  const personal=data.channels.find(c=>c.kind==='personal');
  const pager=`<div class="calendar-controls"><span>${data.total?(data.page-1)*data.limit+1:0}–${Math.min(data.page*data.limit,data.total)} / ${data.total}</span>${button('comm-previous','Previous',data.page<=1?'disabled':'')}${button('comm-next','Next',data.page*data.limit>=data.total?'disabled':'')}</div>`;
  const stream=data.channelId?[...data.messages].reverse():data.messages;
  const empty=active==='Inbox'&&!selected?'Congratulations, your inbox is empty':'No local messages yet';
  const target=selected?`channel:${selected.id}`:'';
  const write=selected?(ctx.commHiddenDrafts?.[target]?`<p style="padding:12px">${button('comm-resume-draft','Resume draft',`data-target="${esc(target)}"`)}</p>`:composer(ctx,target,'comm-send-channel','Local message')):personal?`<p style="padding:12px">${button('comm-channel','Write to My notes',`data-id="${personal.id}"`)}</p>`:'';
  return `<div class="tabs" style="margin:0;padding-left:8px">${['Inbox','Starred','History'].map(name=>button('comm-mailbox',esc(name),`data-box="${name}" class="${!selected&&active===name?'active':''}"`)).join('')}${button('comm-meeting','Start a meeting','title="Schedule a local calendar meeting"')}</div><div style="display:flex;min-height:calc(100% - 38px)"><nav aria-label="Local mailboxes" style="width:190px;flex:none;border-right:1px solid #ddd;background:white;padding:15px"><h4>Channels</h4>${nav}${button('comm-new-channel','Add channel','class="link"')}<h4>Direct Messages</h4>${personal?button('comm-channel','My notes (local)',`data-id="${personal.id}" class="link"`):''}<p class="muted">Only this local account is connected. Remote colleagues are not simulated.</p>${button('comm-due',`${summary.dueActivities||0} due activities`,'class="link"')}</nav><section style="flex:1;min-width:250px"><div style="padding:12px;background:white;border-bottom:1px solid #ddd;display:flex;justify-content:space-between"><strong>${esc(title)}</strong>${button('comm-read-all','Mark all read',!(summary.unread>0)?'disabled':'')}${button('comm-refresh','Refresh')}</div>${pager}${stream.length?stream.map(message=>messageView(ctx,message)).join(''):`<div class="empty"><h2>${empty}</h2><p>${selected?'Write a message below.':'New local unread messages appear here.'}</p></div>`}${write}${pager}</section></div>`;
}
function activityCard(activity,{toolbar=true}={}){return `<article class="activity"><div style="flex:1"><strong>${esc(activity.type)}: ${esc(activity.summary)}</strong><p class="muted">Due ${esc(activity.dueDate)}${activity.done?' · Completed '+esc(stamp(activity.doneAt)):''}</p>${toolbar&&!activity.done?`<div class="line-tools">${button('comm-complete','Mark as Done',`data-id="${activity.id}" data-version="${activity.version}"`)}${button('comm-complete-next','Done &amp; Schedule Next',`data-id="${activity.id}" data-version="${activity.version}"`)}</div>`:''}</div></article>`;}
export function renderRecordCommunication(ctx){
  const saved=!!ctx.record?.id,readonly=!saved||ctx.record.archived,data=currentThread(ctx),open=ctx.commComposerRecord===recordKey(ctx),mode=ctx.commMode||'message',target=`record:${recordKey(ctx)}:${mode}`;
  return `<div class="chatter-tools">${button('comm-compose','Send message',readonly?'disabled':'')}${button('comm-note','Log note',readonly?'disabled':'')}${button('comm-schedule','Schedule activity',readonly?'disabled':'')}${button('form-attachments',`Attachments ${ctx.attachments?.length||0}`,!saved?'disabled':'')}${button('comm-follow',data?.following?'Following':'Follow',!saved?'disabled':'')}${button('comm-followers',`Followers ${data?.followerCount||0}`,!saved?'disabled':'')}${saved?button('comm-load-thread','Refresh'):''}</div>${open?composer(ctx,target,mode==='note'?'comm-send-note':'comm-send-record',mode==='note'?'Local note':'Local record message'):''}${data?.activities?.length?`<section aria-label="Scheduled activities">${data.activities.map(a=>activityCard(a)).join('')}</section>`:''}`;
}

function dialogForm(){return document.querySelector('#dialog form');}
function showDialogError(form,error){const alert=form.querySelector('[role="alert"]');alert.textContent=error.message;alert.hidden=false;}
function activityForm(ctx,reference){
  const html=`<label for="activity-type">Activity Type</label><input id="activity-type" name="type" required maxlength="100" value="To Do"><label for="activity-summary">Summary</label><input id="activity-summary" name="summary" required maxlength="500"><label for="activity-due">Due Date</label><input id="activity-due" name="dueDate" type="date" required value="${today()}"><label for="activity-assignee">Assigned to</label><input id="activity-assignee" value="${esc(ctx.user.name)}" readonly><p class="muted">Assigned only to this local account. Activity types do not send email or place calls.</p><div class="line-tools"><button type="button" data-activity-done>Mark as Done</button><button type="button" data-activity-next>Done &amp; Schedule Next</button></div>`;
  const save=async(form,complete=false)=>{const values=Object.fromEntries(new FormData(form));await ctx.api('/api/communication/activities','POST',{...values,record:reference,assignedTo:ctx.user.id,complete});if(ctx.record?.id===reference.id&&ctx.model===reference.model)await refreshRecord(ctx);else{await refreshSummary(ctx);ctx.render();}ctx.notify(complete?'Activity completed locally.':'Activity scheduled locally.');};
  ctx.modal('Schedule Activity',html,form=>save(form),'Schedule');
  const form=dialogForm();
  const complete=async(next)=>{const buttons=[...form.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);try{if(!form.reportValidity())return;await save(form,true);document.querySelector('#dialog').close();if(next)activityForm(ctx,reference);}catch(error){showDialogError(form,error);}finally{buttons.forEach(b=>b.disabled=false);}};
  form.querySelector('[data-activity-done]').onclick=()=>complete(false);form.querySelector('[data-activity-next]').onclick=()=>complete(true);
  const cancel=form.querySelector('footer [data-close]');if(cancel)cancel.textContent='Discard';
}
async function dueDialog(ctx){
  const {activities}=await ctx.api(`/api/communication/activities?due=1&today=${today()}`);ctx.dueActivities=activities;
  ctx.modal('Due Activities',activities.length?activities.map(a=>`<section>${button('comm-open-record',esc(a.recordNumber),`data-model="${esc(a.model)}" data-id="${a.recordId}" class="link"`)}${activityCard(a)}</section>`).join(''):'<p>No local activities are due.</p>');
  for(const element of dialogForm().querySelectorAll('[data-action]'))element.onclick=()=>communicationAction(element.dataset.action,element,ctx).catch(error=>showDialogError(dialogForm(),error));
}

export async function communicationAction(name,element,ctx){
  if(!name.startsWith('comm-'))return false;
  if(name==='comm-draft'){setDraft(ctx,element.dataset.communicationDraft,element.value);return true;}
  captureCommunicationDraft(ctx);
  if(name==='comm-open-record'){if(typeof document!=='undefined')document.querySelector('#dialog')?.close();ctx.navigate(element.dataset.model,element.dataset.id);return true;}
  if(name==='comm-meeting'){ctx.navigate('meetings','new');return true;}
  if(name==='comm-clear-draft'){setDraft(ctx,element.dataset.target,'');ctx.render();return true;}
  if(name==='comm-hide-draft'){ctx.commComposerRecord=null;ctx.commHiddenDrafts ||= {};ctx.commHiddenDrafts[element.dataset.target]=true;ctx.render();return true;}
  if(name==='comm-resume-draft'){ctx.commHiddenDrafts ||= {};delete ctx.commHiddenDrafts[element.dataset.target];ctx.render();return true;}
  if(name==='comm-mailbox'){ctx.discussTab=element.dataset.box;ctx.commChannelId=null;ctx.commPage=1;await refreshDiscuss(ctx);return true;}
  if(name==='comm-channel'){ctx.commChannelId=Number(element.dataset.id);ctx.commPage=1;await refreshDiscuss(ctx);return true;}
  if(name==='comm-refresh'){await refreshDiscuss(ctx);return true;}
  if(name==='comm-previous'||name==='comm-next'){ctx.commPage=Math.max(1,(ctx.communication?.page||1)+(name==='comm-next'?1:-1));await refreshDiscuss(ctx);return true;}
  if(name==='comm-new-channel'){ctx.modal('New local channel','<label for="channel-name">Channel name</label><input id="channel-name" name="name" required maxlength="80"><p class="muted">This channel stays inside your local app.</p>',async form=>{const channel=await ctx.api('/api/communication/channels','POST',{name:form.elements.name.value});ctx.commChannelId=channel.id;ctx.commPage=1;await refreshDiscuss(ctx);},'Create channel');return true;}
  if(name==='comm-send-channel'||name==='comm-send-record'||name==='comm-send-note'){
    const target=element.dataset.target,body=getDraft(ctx,target).trim();if(!body)throw Error('Write a message or note first.');
    if(name==='comm-send-channel')await ctx.api('/api/communication/messages','POST',{channelId:ctx.communication.channelId,body});
    else if(name==='comm-send-note')await ctx.api(`/api/records/${ctx.model}/${ctx.record.id}/note`,'POST',{body});
    else await ctx.api('/api/communication/messages','POST',{record:recordRef(ctx),body});
    setDraft(ctx,target,'');if(name==='comm-send-channel')await refreshDiscuss(ctx);else{ctx.commComposerRecord=null;await refreshRecord(ctx);}ctx.notify(name==='comm-send-note'?'Note saved locally.':'Message saved locally; no external delivery.');return true;
  }
  if(name==='comm-star'||name==='comm-read'){await ctx.api(`/api/communication/messages/${element.dataset.id}/${name==='comm-star'?'star':'read'}`,'POST',{version:Number(element.dataset.version),[name==='comm-star'?'starred':'read']:element.dataset.value==='true'});await refreshDiscuss(ctx);return true;}
  if(name==='comm-read-all'){await ctx.api('/api/communication/messages/read-all','POST',{});await refreshDiscuss(ctx);return true;}
  if(name==='comm-due'){await dueDialog(ctx);return true;}
  if(name==='comm-load-thread'){await refreshRecord(ctx);return true;}
  if(name==='comm-compose'||name==='comm-note'){ctx.commMode=name==='comm-note'?'note':'message';ctx.commComposerRecord=recordKey(ctx);ctx.render();return true;}
  if(name==='comm-follow'){const data=currentThread(ctx)||await loadRecordCommunication(ctx);const result=await ctx.api(recordPath(ctx)+'/follow','POST',{following:!data.following});ctx.recordCommunication={...data,...result};await refreshSummary(ctx);ctx.render();return true;}
  if(name==='comm-followers'){const data=currentThread(ctx)||await loadRecordCommunication(ctx);ctx.modal('Local followers',data.following?`<p>${esc(ctx.user.name)} follows this record in the local app.</p>`:'<p>This local account is not following the record.</p>');return true;}
  if(name==='comm-schedule'){activityForm(ctx,recordRef(ctx));return true;}
  if(name==='comm-complete'||name==='comm-complete-next'){
    const activity=[...(currentThread(ctx)?.activities||[]),...(ctx.dueActivities||[])].find(a=>a.id===Number(element.dataset.id));if(!activity)throw Error('Reload activities before completing this item.');
    await ctx.api(`/api/communication/activities/${activity.id}/complete`,'POST',{version:Number(element.dataset.version)});
    const reference={model:activity.model,id:activity.recordId};if(ctx.record?.id===activity.recordId&&ctx.model===activity.model)await refreshRecord(ctx);else{await refreshSummary(ctx);ctx.render();}
    if(name==='comm-complete-next')activityForm(ctx,reference);else if(typeof document!=='undefined'&&document.querySelector('#dialog')?.open)await dueDialog(ctx);
    return true;
  }
  return false;
}
