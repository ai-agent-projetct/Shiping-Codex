import { connect as secureConnect } from 'node:tls';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';

const maxBytes=512*1024, fetchLimit=12;
const timeout={connectionTimeout:7000,greetingTimeout:7000,socketTimeout:9000};
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const address=list=>String(list?.text || '').slice(0,1500);
const hostKey=kind=>kind==='incoming'?'Server Name':'SMTP Server';
const hostname=(kind,values)=>String(values[hostKey(kind)] || '').trim().toLowerCase();
const loopback=host=>['localhost','127.0.0.1','::1'].includes(host);

export function createMailTransport(environment=process.env) {
  const hosts=new Set(String(environment.CARGO_MAIL_ALLOWED_HOSTS || '').split(',').map(host=>host.trim().toLowerCase()).filter(Boolean));
  const configured=(kind,values)=>hosts.has(hostname(kind,values));
  function destination(kind,values) {
    const host=hostname(kind,values);
    if(!configured(kind,values))fail(422,'The mail server is outside the configured host list.');
    return host;
  }
  function credentials(values) {
    const user=values.Username,key=values['Credential key'];
    const pass=/^CARGO_MAIL_[A-Z0-9_]+$/.test(key || '')?environment[key]:undefined;
    if(user&&!pass)fail(422,'Set the mail credential environment variable.');
    return user?{user,pass}:undefined;
  }
  function smtp(values) {
    const host=destination('outgoing',values);
    const secure=values['Connection Security']==='SSL/TLS';
    const localClear=loopback(host) && values['Connection Security']==='None' && !values.Username;
    const tls={minVersion:'TLSv1.2'};
    if(values['Authenticate with']==='SSL Certificate') {
      const key=values['Credential key'];
      if(!/^CARGO_MAIL_[A-Z0-9_]+$/.test(key || '') || !environment[key+'_CERT'] || !environment[key+'_KEY'])
        fail(422,'Set the mail certificate and private key environment variables.');
      Object.assign(tls,{cert:environment[key+'_CERT'],key:environment[key+'_KEY']});
    }
    return nodemailer.createTransport({
      ...timeout,host,port:values['SMTP Port'] || (secure?465:587),secure,tls,
      ignoreTLS:localClear,requireTLS:!secure&&!localClear,
      auth:values['Authenticate with']==='SSL Certificate'?undefined:credentials(values),
      disableFileAccess:true,disableUrlAccess:true,maxRecipients:25,logger:false
    });
  }
  async function imap(values,use) {
    const host=destination('incoming',values),auth=credentials(values);
    if(!auth)fail(422,'Enter the mailbox username and credential key.');
    const secure=values['SSL/TLS']===true;
    const client=new ImapFlow({...timeout,host,port:values.Port || (secure?993:143),secure,
      ...(secure?{}:{doSTARTTLS:true}),auth,logger:false,disableAutoIdle:true,maxResponseSize:maxBytes*2,tls:{minVersion:'TLSv1.2'}});
    client.on('error',()=>{});
    try {
      await client.connect();
      return await use(client);
    } finally {client.close();}
  }
  async function pop(values,use) {
    const host=destination('incoming',values),auth=credentials(values);
    if(!values['SSL/TLS']||!auth||/[\r\n]/.test(auth.user+auth.pass))fail(422,'POP requires SSL/TLS and valid mailbox credentials.');
    const socket=secureConnect({host,port:values.Port || 995,minVersion:'TLSv1.2',servername:loopback(host)?undefined:host});
    let transferred=0;
    socket.setTimeout(timeout.socketTimeout,()=>socket.destroy(Error('The POP server timed out.')));
    socket.on('data',chunk=>{transferred+=chunk.length;if(transferred>maxBytes*(fetchLimit+2))socket.destroy(Error('POP response limit exceeded.'));});
    const lines=createInterface({input:socket.setEncoding('latin1'),crlfDelay:Infinity});
    lines.on('error',()=>{});
    const input=lines[Symbol.asyncIterator]();
    const first=async()=>{
      const {value,done}=await input.next();
      if(done||!value.startsWith('+OK'))throw Error('The POP server rejected a command.');
    };
    async function command(name,multiline=false){
      socket.write(name+'\r\n');
      await first();
      if(!multiline)return;
      const result=[];
      while(true) {
        const {value:line,done}=await input.next();
        if(done)throw Error('The POP server closed its response early.');
        if(line==='.')return result;
        result.push(line.startsWith('..')?line.slice(1):line);
      }
    }
    try {
      await once(socket,'secureConnect');
      await first();
      await command('USER '+auth.user);
      await command('PASS '+auth.pass);
      return await use(command);
    } finally {lines.close();socket.destroy();}
  }
  const parse=async(key,source)=>{
    const mail=await simpleParser(source,{skipHtmlToText:true,skipTextToHtml:true,skipImageLinks:true});
    return {key,from:address(mail.from),to:address(mail.to),subject:String(mail.subject || '').slice(0,1500),
      body:String(mail.text || '').slice(0,50000)};
  };
  return {
    configured,
    async verify(kind,values){
      if(kind==='outgoing')return smtp(values).verify();
      if(values['Server Type']==='POP Server')return pop(values,async()=>true);
      return imap(values,async()=>true);
    },
    async send(values,message) {
      const result=await smtp(values).sendMail({from:message.from,to:message.to,cc:message.cc,replyTo:message.replyTo,
        subject:message.subject,text:message.body,messageId:message.messageId,attachments:message.attachment?[message.attachment]:[]});
      if(!result.accepted?.length)throw Error('The SMTP server accepted no recipients.');
      return {accepted:result.accepted.length,rejected:result.rejected?.length || 0};
    },
    async fetch(values,known){
      if(values['Server Type']==='POP Server')return pop(values,async command=>{
        const ids=new Map((await command('UIDL',true)).map(line=>line.trim().split(/\s+/,2)));
        const sizes=await command('LIST',true);
        const selected=sizes.map(line=>line.trim().split(/\s+/,2)).filter(([id,size])=>/^\d+$/.test(id)&&/^\d+$/.test(size)&&+size<=maxBytes&&ids.has(id)&&!known.has('pop:'+ids.get(id))).slice(0,fetchLimit);
        const results=[];
        for(const [id] of selected)results.push(await parse('pop:'+ids.get(id),Buffer.from((await command('RETR '+id,true)).join('\r\n'),'latin1')));
        return results;
      });
      return imap(values,async client=>{
        const lock=await client.getMailboxLock('INBOX',{readOnly:true});
        try {
          const prefix='imap:'+client.mailbox.uidValidity+':';
          const uids=await client.search({smaller:maxBytes},{uid:true});
          const selected=(uids || []).filter(uid=>!known.has(prefix+uid)).slice(0,fetchLimit);
          if(!selected.length)return [];
          const messages=await client.fetchAll(selected,{uid:true,size:true,source:{start:0,maxLength:maxBytes}},{uid:true});
          return Promise.all(messages.filter(message=>message.source&&message.size<=maxBytes).map(message=>parse(prefix+message.uid,message.source)));
        } finally {lock.release();}
      });
    }
  };
}
