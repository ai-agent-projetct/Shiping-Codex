import { integrationSpecs, paymentProviders } from './public/integration-specs.mjs';
import { recordFromRow, transaction } from './db.mjs';
import { cents } from './amounts.mjs';
import { randomUUID } from 'node:crypto';
import { reportWorkbook } from './report-workbook.mjs';

const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const stamp=()=>new Date().toISOString();
const str=value=>String(value ?? '').trim();
const localhost=host=>['localhost','127.0.0.1','::1'].includes(host.toLowerCase());
const modelKey=(spec,item)=>spec==='outgoing_mail_servers'?item.Description:item.Name;
const header=value=>String(value ?? '').replace(/[\r\n]+/g,' ');

export function installIntegrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS integration_configuration(
      id INTEGER PRIMARY KEY, model TEXT NOT NULL, values_json TEXT NOT NULL CHECK(json_valid(values_json)), version INTEGER NOT NULL DEFAULT 1,
      archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))
    );
    CREATE TABLE IF NOT EXISTS local_mail(
      id INTEGER PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, server_id INTEGER,
      status TEXT NOT NULL CHECK(status IN ('Queued','Received')), created_at TEXT NOT NULL, received_at TEXT
    );
    CREATE TABLE IF NOT EXISTS mail_envelopes(
      mail_id INTEGER PRIMARY KEY REFERENCES local_mail(id), mode TEXT NOT NULL, server_version INTEGER NOT NULL,
      cc TEXT NOT NULL, reply_to TEXT NOT NULL, scheduled_at TEXT NOT NULL, message_id TEXT NOT NULL, auto_delete INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS mail_attachments(
      mail_id INTEGER PRIMARY KEY REFERENCES local_mail(id), name TEXT NOT NULL, content BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mail_delivery(
      mail_id INTEGER PRIMARY KEY REFERENCES local_mail(id), status TEXT NOT NULL, attempted_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mail_receipts(
      server_id INTEGER NOT NULL REFERENCES integration_configuration(id), remote_key TEXT NOT NULL,
      PRIMARY KEY(server_id,remote_key)
    );
    CREATE TABLE IF NOT EXISTS payment_provider_config(
      id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, instructions TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS payment_test_runs(
      id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES records(id), status TEXT NOT NULL, amount INTEGER NOT NULL,
      currency TEXT NOT NULL, created_at TEXT NOT NULL
    );
    INSERT OR IGNORE INTO payment_provider_config(id,enabled) VALUES('wire',1),('test',0);
  `);
  if(!db.prepare('PRAGMA table_info(mail_envelopes)').all().some(column=>column.name==='auto_delete'))
    db.exec('ALTER TABLE mail_envelopes ADD COLUMN auto_delete INTEGER NOT NULL DEFAULT 0');
}

const record=row=>({id:row.id,version:row.version,archived:!!row.archived,values:JSON.parse(row.values_json)});
const copyValues=(model,values,catalog)=>{
  const fields=integrationSpecs[model].fields,output={};
  for(const [key,def] of Object.entries(fields)) {
    const raw=values[key] ?? def.default;
    const value=def.type==='checkbox'?raw===true:def.type==='number'&&str(raw)?Number(raw):str(raw);
    if(def.required&&value==='')fail(422,key+' is required.');
    if(def.type==='number'&&value!==''&&(!Number.isSafeInteger(value)||value<0||value>65535))fail(422,key+' must be between 0 and 65535.');
    if(def.choices&&value&&!def.choices.includes(value))fail(422,'Choose a valid '+key+'.');
    if(typeof value==='string'&&value.length>(key==='Body'?50000:1500))fail(422,key+' is too long.');
    output[key]=value;
  }
  if(output['Credential key']&&!/^CARGO_MAIL_[A-Z0-9_]{1,70}$/.test(output['Credential key']))fail(422,'Use a CARGO_MAIL_ environment variable for the credential.');
  if(model==='email_templates'&&output['Applies to']&&!Object.hasOwn(catalog.models,output['Applies to']))fail(422,'Select an existing template model.');
  return output;
};

export function renderMailText(template,values) {
  return String(template || '').replace(/\{\{\s*(?:object\.)?([A-Za-z][A-Za-z0-9_ .-]{0,90}?)\s*\}\}/g,(_,key)=>{
    const val=Object.hasOwn(values,key)?values[key]:'';
    return typeof val==='object'?'':String(val ?? '');
  });
}

async function mailOperation(run){
  try {return await run();}
  catch(error) {
    if(error.status===422)throw error;
    fail(502,'The mail server did not complete the operation. Check the network and server configuration.');
  }
}

function emailAttachment(type,source,definition,name) {
  if(!type)return null;
  if(!source)fail(422,'Select a source record for the report attachment.');
  const v=source.values,journal=type==='Journal Items';
  const fieldNames=journal?['Date','Account','Label','Currency','Debit','Credit']:
    [...new Set(['Number','Status',...definition.columns || [],...(definition.sections || []).flatMap(section=>section.fields || [])])];
  const records=journal?v.lines?.['Journal Items'] || []:[{...v,Number:source.number,Status:source.state}];
  if(!records.length)fail(422,'There are no journal items to attach.');
  const base=str(renderMailText(name,{...v,Number:source.number}) || source.number || 'Record').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'-').slice(0,150);
  return {filename:base.replace(/\.xlsx$/i,'')+'.xlsx',content:reportWorkbook({columns:fieldNames.map(key=>({key,label:key})),rows:records})};
}

function recipients(db,value) {
  return str(value).split(',').map(str).filter(Boolean).map(name=>{
    const matches=db.prepare("SELECT data FROM records WHERE model IN ('contacts','vendors') AND NOT archived AND json_extract(data,'$.Name')=? LIMIT 2").all(name);
    const email=matches.length===1?JSON.parse(matches[0].data).Email:'';
    if(!email)fail(422,'Every selected recipient needs a unique contact with an email address.');
    return email;
  }).join(', ');
}

function deliverToInbox(db,server,message,when) {
  if(server['Create a New Record']!=='Inbox message')return;
  const emails=new Set((message.to.toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g) || []));
  for(const email of emails) {
    const user=db.prepare('SELECT id FROM users WHERE email=? AND active=1 AND invite_hash IS NULL').get(email);
    if(!user)continue;
    db.prepare("INSERT OR IGNORE INTO comm_channels(user_id,name,name_key,kind,created_at) VALUES(?,'Incoming mail','local-incoming-mail','personal',?)").run(user.id,when);
    const channel=db.prepare("SELECT id FROM comm_channels WHERE user_id=? AND name_key='local-incoming-mail'").get(user.id);
    db.prepare('INSERT INTO comm_messages(user_id,channel_id,body,created_at) VALUES(?,?,?,?)')
      .run(user.id,channel.id,[message.subject,message.from,message.body].filter(Boolean).join('\n\n'),when);
  }
}

export async function integrationsAction(db,catalog,method,path,input,mailTransport) {
  const mailId=path.match(/^local_mail\/(\d+)$/)?.[1];
  if(mailId&&method==='GET'){
    const mail=db.prepare(`SELECT m.id,m.sender,m.recipient,m.subject,m.body,m.created_at,COALESCE(d.status,m.status) AS status,a.name AS attachment
      FROM local_mail m LEFT JOIN mail_delivery d ON d.mail_id=m.id LEFT JOIN mail_attachments a ON a.mail_id=m.id WHERE m.id=?`).get(Number(mailId));
    if(!mail)fail(404,'Message not found.');
    return mail;
  }
  const delivery=path.match(/^local_mail\/(\d+)\/send$/);
  if(delivery&&method==='POST'){
    const id=Number(delivery[1]);
    const mail=db.prepare("SELECT m.*,e.mode,e.server_version,e.cc,e.reply_to,e.scheduled_at,e.message_id,e.auto_delete FROM local_mail m JOIN mail_envelopes e ON e.mail_id=m.id WHERE m.id=? AND m.status='Queued' AND e.mode='smtp'").get(id);
    if(!mail)fail(404,'Queued SMTP message not found.');
    const config=db.prepare("SELECT * FROM integration_configuration WHERE model='outgoing_mail_servers' AND id=? AND NOT archived").get(mail.server_id);
    if(!config||config.version!==mail.server_version)fail(409,'The outgoing server changed after this message was queued. Review the message and queue it again.');
    if(mail.scheduled_at&&Date.parse(mail.scheduled_at)>Date.now())fail(409,'This message is scheduled for later.');
    const server=record(config).values;
    if(!server.Active||server.Status!=='Confirmed'||!mailTransport?.send)fail(409,'Confirm the outgoing SMTP server first.');
    const insert=db.prepare("INSERT OR IGNORE INTO mail_delivery VALUES(?,'Sending',?)").run(id,stamp());
    if(!insert.changes)fail(409,'There is already a recorded delivery attempt for this message.');
    try {
      const attachment=db.prepare('SELECT name,content FROM mail_attachments WHERE mail_id=?').get(id);
      const result=await mailOperation(()=>mailTransport.send(server,{from:mail.sender,to:mail.recipient,cc:mail.cc,replyTo:mail.reply_to,subject:mail.subject,body:mail.body,
        messageId:mail.message_id,attachment:attachment?{filename:attachment.name,content:Buffer.from(attachment.content)}:undefined}));
      const status=result.rejected?'Partially sent':'Sent';
      transaction(db,()=>{
        db.prepare('UPDATE mail_delivery SET status=? WHERE mail_id=?').run(status,id);
        if(mail.auto_delete&&status==='Sent'){
          db.prepare("UPDATE local_mail SET body='' WHERE id=?").run(id);
          db.prepare('DELETE FROM mail_attachments WHERE mail_id=?').run(id);
        }
      });
      return {status};
    } catch(error) {
      db.prepare("UPDATE mail_delivery SET status='Check delivery' WHERE mail_id=?").run(id);
      throw error;
    }
  }
  if(path==='payment_acquirers'&&method==='GET'){
    const settings=new Map(db.prepare('SELECT * FROM payment_provider_config').all().map(row=>[row.id,row]));
    return {providers:paymentProviders.map(item=>({...item,enabled:!!settings.get(item.id)?.enabled,instructions:settings.get(item.id)?.instructions || '',version:settings.get(item.id)?.version})),
      tests:db.prepare('SELECT t.id,r.number,t.status,t.amount,t.currency,t.created_at FROM payment_test_runs t JOIN records r ON r.id=t.invoice_id ORDER BY t.id DESC LIMIT 30').all()};
  }
  if(path.startsWith('payment_acquirers/')&&method==='POST'){
    const key=path.split('/')[1],config=db.prepare('SELECT * FROM payment_provider_config WHERE id=?').get(key);
    if(!config)fail(422,'The provider adapter is unavailable.');
    if(path.endsWith('/configure')){
      if(typeof input.enabled!=='boolean'||typeof input.instructions!=='string'||input.instructions.length>6000)fail(422,'Enter a valid acquirer configuration.');
      const saved=db.prepare('UPDATE payment_provider_config SET enabled=?,instructions=?,version=version+1 WHERE id=? AND version=?')
        .run(+input.enabled,input.instructions.trim(),key,input.version);
      if(!saved.changes)fail(409,'The payment configuration changed. Reload and try again.');
      return {saved:true};
    }
    if(!config.enabled)fail(409,'Enable this acquirer first.');
    const invoice=db.prepare("SELECT * FROM records WHERE number=? AND model='invoices' AND state='Posted' AND archived=0").get(str(input.invoice));
    if(!invoice)fail(404,'Enter an active posted customer invoice number.');
    const document=recordFromRow(invoice),amount=cents(document.values.Total,'Invoice total'),currency=document.values.Currency;
    if(key==='wire'&&path.endsWith('/instructions')){
      if(!config.instructions)fail(422,'Save wire transfer instructions first.');
      return {invoice:document.number,amount:amount/100,currency,instructions:config.instructions};
    }
    if(key==='test'&&path.endsWith('/test')){
      if(!['Authorized','Declined'].includes(input.status))fail(422,'Choose a test result.');
      const test=db.prepare('INSERT INTO payment_test_runs(invoice_id,status,amount,currency,created_at) VALUES(?,?,?,?,?)')
        .run(document.id,input.status,amount,currency,stamp());
      return {id:Number(test.lastInsertRowid),status:input.status,amount:amount/100,currency,test:true};
    }
    fail(404,'Unknown acquirer action.');
  }
  const match=path.match(/^(outgoing_mail_servers|incoming_mail_servers|email_templates)(?:\/(\d+)(?:\/(test|fetch|preview|queue|archive))?)?$/);
  if(!match)return undefined;
  const [,model,rawId,action]=match,id=Number(rawId);
  const find=(type,recordId)=>db.prepare('SELECT * FROM integration_configuration WHERE model=? AND id=?').get(type,recordId);
  const current=id?find(model,id):null;
  if(id&&!current)fail(404,'Configuration not found.');
  if(method==='GET'&&!id){
    const models=Object.entries(catalog.models).filter(([,spec])=>!['report','directory','administration'].includes(spec.view))
      .map(([key,spec])=>({id:key,label:spec.title}));
    return {records:db.prepare('SELECT * FROM integration_configuration WHERE model=? AND NOT archived ORDER BY id').all(model).map(record),models,
      servers:model==='email_templates'?db.prepare("SELECT * FROM integration_configuration WHERE model='outgoing_mail_servers' AND NOT archived").all().map(record).map(row=>({id:row.id,label:row.values.Description})):[],
      mail:model==='email_templates'||model==='incoming_mail_servers'?db.prepare(`SELECT m.id,m.recipient,m.subject,
        COALESCE(d.status,m.status) AS status,m.created_at,e.mode FROM local_mail m
        LEFT JOIN mail_delivery d ON d.mail_id=m.id LEFT JOIN mail_envelopes e ON e.mail_id=m.id ORDER BY m.id DESC LIMIT 30`).all():[]};
  }
  if(!action&&((method==='PUT'&&id)||(method==='POST'&&!id))){
    const values=copyValues(model,input.values || {},catalog);
    if(!modelKey(model,values))fail(422,'Enter a configuration name.');
    if(!id){
      const inserted=db.prepare('INSERT INTO integration_configuration(model,values_json) VALUES(?,?)').run(model,JSON.stringify(values));
      return record(find(model,inserted.lastInsertRowid));
    }
    const previous=record(current);
    const relevantFields=['SMTP Server','SMTP Port','Server Type','Server Name','Port','SSL/TLS','Username','Credential key','Authenticate with','Connection Security','Active'];
    if(relevantFields.every(key=>values[key]===previous.values[key])){
      for(const key of ['Status','Last Fetch Date'])if(previous.values[key])values[key]=previous.values[key];
    }
    if(!db.prepare('UPDATE integration_configuration SET values_json=?,version=version+1 WHERE id=? AND version=? AND NOT archived')
      .run(JSON.stringify(values),id,input.version).changes)fail(409,'The configuration changed. Reload and try again.');
    return record(find(model,id));
  }
  if(!current || method!=='POST')fail(404,'Unknown configuration action.');
  if(current.archived||input.version!==current.version)fail(409,'The configuration changed. Reload and try again.');
  const update=row=>{
    if(!db.prepare('UPDATE integration_configuration SET values_json=?,version=version+1 WHERE id=? AND version=? AND NOT archived')
      .run(JSON.stringify(row),id,current.version).changes)fail(409,'The configuration changed. Reload and try again.');
  };
  if(action==='archive'){
    db.prepare('UPDATE integration_configuration SET archived=1,version=version+1 WHERE id=? AND version=?').run(id,current.version);
    return {archived:true};
  }
  const values=record(current).values;
  if(model==='email_templates'&&['preview','queue'].includes(action)){
    const row=input.number?db.prepare('SELECT * FROM records WHERE model=? AND number=? AND NOT archived').get(values['Applies to'],str(input.number)):null;
    if(input.number&&!row)fail(404,'The template record was not found.');
    const source=recordFromRow(row),data=source?{...source.values,Number:source.number}:{};
    const render=key=>renderMailText(values[key],data);
    const to=[render('To (Emails)'),recipients(db,render('To (Partners)'))].filter(Boolean).join(', ');
    const message={from:header(render('From')),to:header(to || (values['Default recipients']?data.Email:'')),
      cc:header(render('Cc')),replyTo:header(render('Reply To')),subject:header(render('Subject')),body:render('Body')};
    const attachment=emailAttachment(values['Optional report to print and attach'],source,catalog.models[values['Applies to']],values['Report Filename']);
    if(action==='preview')return {...message,attachment:attachment?.filename || ''};
    const server=find('outgoing_mail_servers',Number(values['Outgoing Mail Server']));
    if(!server||server.archived)fail(422,'Select an outgoing mail server.');
    const route=record(server).values;
    if(!route.Active||route.Status!=='Confirmed')fail(409,'Test and confirm the outgoing mail server first.');
    if(!message.to||!message.from)fail(422,'Enter sender and recipient email addresses.');
    const scheduled=values['Scheduled Send Date'];
    if(scheduled&&!Number.isFinite(Date.parse(scheduled)))fail(422,'Enter a valid scheduled date.');
    const mode=mailTransport?.configured?.('outgoing',route) || !localhost(route['SMTP Server'] || '')?'smtp':'local';
    return transaction(db,()=>{
      const result=db.prepare("INSERT INTO local_mail(sender,recipient,subject,body,server_id,status,created_at) VALUES(?,?,?,?,?,'Queued',?)")
        .run(message.from,message.to,message.subject,message.body,server.id,stamp());
      const id=Number(result.lastInsertRowid);
      db.prepare('INSERT INTO mail_envelopes(mail_id,mode,server_version,cc,reply_to,scheduled_at,message_id,auto_delete) VALUES(?,?,?,?,?,?,?,?)')
        .run(id,mode,server.version,message.cc,message.replyTo,scheduled,`<${randomUUID()}@cargo.local>`,+values['Auto Delete']);
      if(attachment)db.prepare('INSERT INTO mail_attachments VALUES(?,?,?)').run(id,attachment.filename,attachment.content);
      return {id,status:'Queued',mode};
    });
  }
  const inbound=model==='incoming_mail_servers';
  const local=inbound?values['Server Type']==='Local Server':localhost(values['SMTP Server'] || '')&&!mailTransport?.configured?.('outgoing',values);
  if(!values.Active)fail(409,'Enable the mail server first.');
  if(action==='test'){
    if(!local){
      if(!mailTransport?.verify)fail(422,'Connect a mail transport for this remote server before confirming it.');
      await mailOperation(()=>mailTransport.verify(inbound?'incoming':'outgoing',values));
    }
    update({...values,Status:'Confirmed'});
    return {status:'Confirmed'};
  }
  if(action==='fetch'&&inbound){
    if(values.Status!=='Confirmed')fail(409,'Test and confirm the incoming server first.');
    if(!local){
      if(!mailTransport?.fetch)fail(422,'Remote mailbox fetching requires a configured connector.');
      const prefix=String(values['Server Name']).toLowerCase()+' / '+values.Username+' / ';
      const known=new Set(db.prepare('SELECT remote_key FROM mail_receipts WHERE server_id=?').all(id)
        .map(row=>row.remote_key).filter(key=>key.startsWith(prefix)).map(key=>key.slice(prefix.length)));
      const messages=await mailOperation(()=>mailTransport.fetch(values,known));
      return transaction(db,()=>{
        let received=0;
        const seen=db.prepare('INSERT OR IGNORE INTO mail_receipts VALUES(?,?)');
        const store=db.prepare("INSERT INTO local_mail(sender,recipient,subject,body,server_id,status,created_at,received_at) VALUES(?,?,?,?,?,'Received',?,?)");
        const when=stamp();
        for(const message of messages)if(seen.run(id,prefix+message.key).changes){
          store.run(message.from,message.to,message.subject,message.body,id,when,when);
          deliverToInbox(db,values,message,when);
          received++;
        }
        update({...values,'Last Fetch Date':when});
        return {received};
      });
    }
    return transaction(db,()=>{
      const when=stamp();
      const received=db.prepare(`UPDATE local_mail SET status='Received',received_at=? WHERE status='Queued' AND id IN
        (SELECT mail_id FROM mail_envelopes WHERE mode='local' AND (scheduled_at='' OR datetime(scheduled_at)<=datetime('now','localtime')))
        RETURNING sender AS "from",recipient AS "to",subject,body`).all(when);
      for(const message of received)deliverToInbox(db,values,message,when);
      update({...values,'Last Fetch Date':when});
      return {received:received.length};
    });
  }
  fail(404,'Unknown mail action.');
}
