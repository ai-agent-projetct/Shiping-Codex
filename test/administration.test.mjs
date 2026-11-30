import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../server.mjs';

test('workspace administration, mail and acquirers use authenticated local workflows',async t=>{
  const adminPassword='local-admin-fixture-password',viewerPassword='local-viewer-fixture-password';
  const remoteMessages=[];
  const mailTransport={
    configured:(_kind,values)=>values['SMTP Server']==='smtp.example.test',
    verify:async()=>true,
    send:async(_route,message)=>{remoteMessages.push(message);return {accepted:1,rejected:0};},
    fetch:async(_route,known)=>known.has('fixture-1')?[]:[{key:'fixture-1',from:'remote@example.test',to:'cargo@example.test',subject:'Mailbox Test',body:'Synthetic payload'}]
  };
  const app=createApp({dbPath:':memory:',adminPassword,mailTransport});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+app.server.address().port;
  function client(){
    const headers={'content-type':'application/json'};
    const request=async(path,{method='GET',body,status=200}={})=>{
      const response=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      const result=await response.json();
      assert.equal(response.status,status,JSON.stringify(result));
      if(response.headers.has('set-cookie'))headers.cookie=response.headers.get('set-cookie').split(';')[0];
      if(result.csrf)headers['x-csrf-token']=result.csrf;
      return result;
    };
    const post=(path,body,status=200)=>request(path,{method:'POST',body,status});
    return {request,post,headers};
  }
  const admin=client(),viewer=client();
  try {
    await admin.post('/api/login',{email:'admin@cargo.local',password:adminPassword});
    await t.test('invitation is single-use and read-only access is enforced by the server',async()=>{
      const invitation=await admin.post('/api/admin/users',{name:'QA Viewer',login:'viewer@example.test',role:'viewer',details:{'Allowed Companies':'QA Agency','Default Company':'QA Agency'}});
      assert.equal(invitation.user.pending,true);
      assert.match(invitation.invitation,/^[a-f0-9]{64}$/);
      assert.doesNotMatch(JSON.stringify(await admin.request('/api/admin/users')),new RegExp(invitation.invitation));
      await viewer.post('/api/login',{email:'viewer@example.test',password:viewerPassword},401);
      await viewer.post('/api/activate-account',{token:invitation.invitation,password:viewerPassword});
      await viewer.post('/api/activate-account',{token:invitation.invitation,password:viewerPassword},404);
      const session=await viewer.post('/api/login',{email:'viewer@example.test',password:viewerPassword});
      assert.equal(session.user.role,'viewer');
      assert.ok((await viewer.request('/api/records/contacts')).records);
      await viewer.post('/api/records/contacts',{values:{Name:'Disallowed'}},403);
      await viewer.request('/api/admin/users',{status:403});
      await viewer.request('/api/records/email_templates',{status:403});
      assert.equal((await viewer.request('/api/catalog')).models.users,undefined);
      const current=(await admin.request('/api/admin/users')).users.find(row=>row.id===invitation.user.id);
      assert.ok(current.latest);
      assert.equal(current.pending,false);
      await admin.request('/api/admin/users/'+current.id,{method:'PUT',body:{...current,active:false}});
      await viewer.request('/api/records/contacts',{status:401});
    });
    await t.test('module availability and access inventories follow the real catalog',async()=>{
      const apps=await admin.request('/api/admin/apps');
      assert.ok(apps.apps.some(item=>item.id==='calendar'&&item.installed));
      await admin.post('/api/admin/apps',{id:'calendar',installed:false});
      assert.equal((await admin.request('/api/catalog')).modules.some(item=>item.id==='calendar'),false);
      await admin.request('/api/records/meetings',{status:404});
      await admin.post('/api/admin/apps',{id:'calendar',installed:true});
      assert.ok((await admin.request('/api/catalog')).models.meetings);
      assert.ok((await admin.request('/api/admin/menu_items')).rows.some(item=>item.path.includes('Aged Receivable')));
      assert.equal((await admin.request('/api/admin/models')).rows.find(item=>item.key==='users').allowed,false);
    });
    await t.test('tested mail servers render a real template, queue and receive local mail',async()=>{
      const contact=await admin.post('/api/records/contacts',{values:{Name:'Mail Fixture',Email:'admin@cargo.local'}},201);
      const outgoing=await admin.post('/api/admin/outgoing_mail_servers',{values:{Description:'Fixture Outbox','SMTP Server':'localhost'}});
      await admin.post('/api/admin/outgoing_mail_servers/'+outgoing.id+'/test',{version:outgoing.version});
      const server=await admin.post('/api/admin/incoming_mail_servers',{values:{Name:'Fixture Inbox','Server Type':'Local Server','Create a New Record':'Inbox message'}});
      await admin.post('/api/admin/incoming_mail_servers/'+server.id+'/test',{version:server.version});
      const template=await admin.post('/api/admin/email_templates',{values:{Name:'Fixture Welcome','Applies to':'contacts',Subject:'Hello {{ object.Name }}',
        Body:'Number {{ object.Number }}',From:'sender@example.test','To (Emails)':'{{ object.Email }}','Outgoing Mail Server':String(outgoing.id),
        'Optional report to print and attach':'Record Details','Report Filename':'Contact {{ object.Number }}'}});
      const endpoint='/api/admin/email_templates/'+template.id;
      const params={version:template.version,number:contact.number};
      const message=await admin.post(endpoint+'/preview',params);
      assert.equal(message.subject,'Hello Mail Fixture');
      assert.equal(message.to,'admin@cargo.local');
      assert.equal(message.attachment,'Contact '+contact.number+'.xlsx');
      const queued=await admin.post(endpoint+'/queue',params);
      assert.equal(queued.status,'Queued');
      const received=await admin.post('/api/admin/incoming_mail_servers/'+server.id+'/fetch',{version:server.version+1});
      assert.equal(received.received,1);
      assert.equal((await admin.request('/api/admin/email_templates')).mail[0].status,'Received');
      assert.equal((await admin.request('/api/admin/local_mail/'+queued.id)).attachment,message.attachment);
      assert.match((await admin.request('/api/communication/messages?box=inbox')).messages[0].body,/Hello Mail Fixture/);
    });
    await t.test('manual wire instructions and a test authorization do not post a payment',async()=>{
      const draft=await admin.post('/api/records/invoices',{values:{Customer:'QA Principal','Invoice Date':'2026-11-26',Currency:'PKR',lines:{'Invoice Lines':[{Quantity:1,Price:30}]}}},201);
      const invoice=await admin.post('/api/records/invoices/'+draft.id+'/transition',{state:'Posted',version:draft.version});
      const settings=await admin.request('/api/admin/payment_acquirers');
      const wire=settings.providers.find(item=>item.id==='wire'),test=settings.providers.find(item=>item.id==='test');
      await admin.post('/api/admin/payment_acquirers/wire/configure',{enabled:true,instructions:'Include the invoice reference.',version:wire.version});
      assert.deepEqual(await admin.post('/api/admin/payment_acquirers/wire/instructions',{invoice:invoice.number}),{invoice:invoice.number,amount:30,currency:'PKR',instructions:'Include the invoice reference.'});
      await admin.post('/api/admin/payment_acquirers/test/configure',{enabled:true,instructions:'',version:test.version});
      assert.equal((await admin.post('/api/admin/payment_acquirers/test/test',{invoice:invoice.number,status:'Authorized'})).test,true);
      assert.equal((await admin.request('/api/records/payments')).total,0);
    });
    await t.test('explicit delivery sends a queued message once, and remote fetch deduplicates messages',async()=>{
      const out=await admin.post('/api/admin/outgoing_mail_servers',{values:{Description:'Remote Fixture','SMTP Server':'smtp.example.test'}});
      await admin.post('/api/admin/outgoing_mail_servers/'+out.id+'/test',{version:out.version});
      const template=await admin.post('/api/admin/email_templates',{values:{Name:'Remote Fixture',Subject:'Subject',Body:'Body',
        From:'from@example.test','To (Emails)':'to@example.test','Outgoing Mail Server':String(out.id)}});
      const queued=await admin.post('/api/admin/email_templates/'+template.id+'/queue',{version:template.version});
      assert.equal(queued.mode,'smtp');
      assert.equal(remoteMessages.length,0);
      const send='/api/admin/local_mail/'+queued.id+'/send';
      const attempts=await Promise.all([fetch(base+send,{method:'POST',headers:admin.headers,body:'{}'}),
        fetch(base+send,{method:'POST',headers:admin.headers,body:'{}'})]);
      assert.deepEqual(attempts.map(response=>response.status).sort(),[200,409]);
      assert.equal(remoteMessages.length,1);
      assert.equal(remoteMessages[0].to,'to@example.test');
      const incoming=await admin.post('/api/admin/incoming_mail_servers',{values:{Name:'Remote Inbox','Server Type':'IMAP Server','Server Name':'imap.example.test',Username:'cargo'}});
      const inbox='/api/admin/incoming_mail_servers/'+incoming.id;
      await admin.post(inbox+'/test',{version:incoming.version});
      assert.equal((await admin.post(inbox+'/fetch',{version:incoming.version+1})).received,1);
      assert.equal((await admin.post(inbox+'/fetch',{version:incoming.version+2})).received,0);
    });
  } finally {await app.close();}
});
