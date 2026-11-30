import { randomBytes, createHash } from 'node:crypto';
import { transaction } from './db.mjs';

const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const digest=value=>createHash('sha256').update(value).digest('hex');
const text=(value,limit=250)=>String(value ?? '').trim().slice(0,limit);
export const administrationModels=new Set(['users','groups','menu_items','models','apps','payment_acquirers','outgoing_mail_servers','incoming_mail_servers','email_templates']);
const restrictedModels=new Set([...administrationModels,'settings','accounting_settings']);
export const groups=Object.freeze([
  {id:'admin',name:'Administrator',description:'Manages the workspace, integrations and user access.'},
  {id:'operator',name:'Agency User',description:'Reads and changes agency business records and runs reports.'},
  {id:'viewer',name:'Read-only User',description:'Reads agency business records and runs reports.'}
]);
const optionalApps=new Set(['calendar','schedules']);
const appModels={calendar:'meetings',schedules:'schedules'};

export function installAdministration(db) {
  const columns=new Set(db.prepare('PRAGMA table_info(users)').all().map(row=>row.name));
  for(const [name,sql] of Object.entries({
    active:'INTEGER NOT NULL DEFAULT 1', language:"TEXT NOT NULL DEFAULT 'English'",
    profile:"TEXT NOT NULL DEFAULT '{}'", last_authentication:'TEXT', version:'INTEGER NOT NULL DEFAULT 1',
    invite_hash:'TEXT', invite_expires:'INTEGER'
  })) if(!columns.has(name))db.exec(`ALTER TABLE users ADD COLUMN ${name} ${sql}`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_availability(id TEXT PRIMARY KEY, installed INTEGER NOT NULL CHECK(installed IN (0,1)));
    CREATE TABLE IF NOT EXISTS administration_log(id INTEGER PRIMARY KEY, actor INTEGER NOT NULL REFERENCES users(id), action TEXT NOT NULL, target TEXT NOT NULL, created_at TEXT NOT NULL);
  `);
}

const log=(db,user,action,target)=>db.prepare('INSERT INTO administration_log(actor,action,target,created_at) VALUES(?,?,?,?)').run(user.id,action,String(target),new Date().toISOString());

export function availableCatalog(db,catalog,user) {
  const disabled=new Set(db.prepare('SELECT id FROM app_availability WHERE NOT installed').all().map(row=>row.id));
  const inactiveModels=new Set([...disabled].map(id=>appModels[id]));
  const permitted=model=>!inactiveModels.has(model) && (!user||user.role==='admin'||!restrictedModels.has(model));
  function menus(entries) {
    return entries.filter(entry=>!entry.model||permitted(entry.model)).flatMap(entry=>{
      if(!entry.items)return [entry];
      const items=menus(entry.items);
      return items.length?[{...entry,items}]:[];
    });
  }
  return {
    ...catalog,
    models:Object.fromEntries(Object.entries(catalog.models).filter(([model])=>permitted(model))),
    modules:(catalog.modules || []).filter(module=>!disabled.has(module.id)&&permitted(module.defaultModel)).map(module=>({...module,menus:menus(module.menus)}))
  };
}

export function protectAdministration(user,path,method) {
  if(user.role==='admin')return;
  const match=path.match(/^\/api\/(?:records|import|communication\/records)\/([a-z0-9_]+)/);
  if(path.startsWith('/api/admin/') || match&&restrictedModels.has(match[1]))fail(403,'Administrator access is required.');
  if(user.role!=='operator' && !['GET','HEAD'].includes(method) && path!=='/api/logout')fail(403,'This account has read-only access.');
}

function profile(input) {
  const Preferences={};
  for(const name of ['Allowed Companies','Default Company','Department','Manager/Document Approver'])Preferences[name]=text(input[name],800);
  Preferences['Is Approval Authority']=input['Is Approval Authority']===true;
  const allowed=Preferences['Allowed Companies'].split(',').map(part=>part.trim()).filter(Boolean);
  if(allowed.length && Preferences['Default Company'] && !allowed.includes(Preferences['Default Company']))fail(422,'Default Company must be included in Allowed Companies.');
  return Preferences;
}
function publicUser(row) {
  const details=JSON.parse(row.profile);
  return {id:row.id,name:row.name,login:row.email,language:row.language,role:row.role,active:Boolean(row.active),
    latest:row.last_authentication || '',pending:Boolean(row.invite_hash),version:row.version,details};
}
const directoryFields='id,name,email,language,role,active,last_authentication,invite_hash,version,profile';
const userRow=(db,id)=>db.prepare(`SELECT ${directoryFields} FROM users WHERE id=?`).get(id);

function menuRows(catalog) {
  const rows=[];
  const walk=(entries,parts)=>entries.forEach(entry=>{
    const path=[...parts,entry.label];
    if(entry.model)rows.push({key:entry.model,path:path.join(' / ')});
    if(entry.items)walk(entry.items,path);
  });
  for(const module of catalog.modules || [])walk(module.menus,[module.label]);
  return rows;
}

export function activateUser(db,input,hashPassword) {
  if(!/^[a-f0-9]{64}$/.test(input.token || '') || typeof input.password!=='string' || input.password.length<12 || input.password.length>256)
    fail(422,'Use a valid invitation and a password of 12 to 256 characters.');
  const hash=digest(input.token);
  return transaction(db,()=>{
    const entry=db.prepare('SELECT id FROM users WHERE invite_hash=? AND invite_expires>? AND active=1').get(hash,Date.now());
    if(!entry)fail(404,'This invitation is expired or has already been used.');
    db.prepare('UPDATE users SET password=?,invite_hash=NULL,invite_expires=NULL,version=version+1 WHERE id=?').run(hashPassword(input.password),entry.id);
    return {ready:true};
  });
}

export function administrationAction(db,catalog,user,method,path,input,hashPassword) {
  if(method==='GET') {
    if(path==='users')return {users:db.prepare(`SELECT ${directoryFields} FROM users ORDER BY name,id`).all().map(publicUser),groups};
    if(path==='groups')return {groups:groups.map(group=>({...group,members:db.prepare('SELECT COUNT(*) AS n FROM users WHERE role=? AND active=1').get(group.id).n}))};
    if(path==='menu_items')return {rows:menuRows(catalog).map(row=>({...row,allowed:!restrictedModels.has(row.key)}))};
    if(path==='models')return {rows:Object.entries(catalog.models).map(([key,def])=>({key,description:def.title,allowed:!restrictedModels.has(key),fields:[...new Set([...def.columns || [],...(def.sections || []).flatMap(section=>section.fields || [])])]}))};
    if(path==='apps') {
      const installed=new Map(db.prepare('SELECT id,installed FROM app_availability').all().map(r=>[r.id,Boolean(r.installed)]));
      return {apps:(catalog.modules||[]).filter(module=>module.id!=='apps_duplicate').map(module=>({id:module.id,label:module.label,destination:module.defaultModel,
        installed:installed.get(module.id) ?? true,optional:optionalApps.has(module.id),items:menuRows({modules:[module]}).length}))};
    }
  }
  if(path==='apps'&&method==='POST') {
    if(!optionalApps.has(input.id)||typeof input.installed!=='boolean')fail(422,'Choose an optional application and installation state.');
    transaction(db,()=>{
      db.prepare('INSERT INTO app_availability VALUES(?,?) ON CONFLICT(id) DO UPDATE SET installed=excluded.installed').run(input.id,Number(input.installed));
      log(db,user,input.installed?'Install app':'Disable app',input.id);
    });
    return {installed:input.installed};
  }
  const identity=path.match(/^users(?:\/(\d+))?$/);
  if(!identity || !['POST','PUT'].includes(method) || (method==='PUT')!==Boolean(identity[1]))fail(404,'Unknown administration action.');
  const name=text(input.name),login=text(input.login).toLowerCase(),role=input.role;
  if(!name||!/^\S+@[^\s@]+\.[^\s@]+$/.test(login)||!groups.some(group=>group.id===role))fail(422,'Enter a name, a valid email address and an access group.');
  const language=text(input.language)||'English', details=JSON.stringify(profile(input.details || {}));
  return transaction(db,()=>{
    const id=identity[1]?Number(identity[1]):null;
    const previous=id?userRow(db,id):null;
    if(id&&!previous)fail(404,'User not found.');
    if(id&&previous.version!==input.version)fail(409,'The user changed. Reload and try again.');
    if(db.prepare('SELECT id FROM users WHERE email=? AND id<>?').get(login,id||0))fail(409,'That login is already in use.');
    if(id) {
      const active=input.active===true;
      if(id===user.id&&(!active||role!=='admin'))fail(409,'You must keep your own administrator access.');
      db.prepare('UPDATE users SET name=?,email=?,role=?,language=?,profile=?,active=?,version=version+1 WHERE id=?').run(name,login,role,language,details,+active,id);
      if(!active || previous.role!==role || previous.email!==login)db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
      log(db,user,'Edit user',id);
      return {user:publicUser(userRow(db,id))};
    }
    const invitation=randomBytes(32).toString('hex');
    const result=db.prepare('INSERT INTO users(name,email,password,role,language,profile,invite_hash,invite_expires) VALUES(?,?,?,?,?,?,?,?)')
      .run(name,login,hashPassword(randomBytes(48).toString('hex')),role,language,details,digest(invitation),Date.now()+86400000);
    log(db,user,'Invite user',result.lastInsertRowid);
    return {user:publicUser(userRow(db,result.lastInsertRowid)),invitation};
  });
}
