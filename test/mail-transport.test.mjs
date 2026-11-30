import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { createMailTransport } from '../mail-transport.mjs';

test('the configured SMTP transport verifies and sends only on an explicit request',async()=>{
  const captured=[];
  const sockets=new Set();
  const server=createServer(socket=>{
    sockets.add(socket);
    socket.once('close',()=>sockets.delete(socket));
    socket.write('220 mail.fixture ESMTP\r\n');
    let message;
    createInterface({input:socket,crlfDelay:Infinity}).on('line',line=>{
      if(message){
        if(line!=='.')return void message.push(line);
        captured.push(message.join('\n'));
        message=null;socket.write('250 Queued\r\n');return;
      }
      if(/^(EHLO|HELO) /.test(line))socket.write('250 mail.fixture\r\n');
      else if(/^(MAIL FROM:|RCPT TO:)/.test(line))socket.write('250 Accepted\r\n');
      else if(line==='DATA'){message=[];socket.write('354 Send body\r\n');}
      else if(line==='QUIT')socket.end('221 Closing\r\n');
      else socket.write('500 Unknown command\r\n');
    });
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const values={'SMTP Server':'127.0.0.1','SMTP Port':server.address().port,'Connection Security':'None'};
  const adapter=createMailTransport({CARGO_MAIL_ALLOWED_HOSTS:'127.0.0.1'});
  try {
    await assert.rejects(createMailTransport({}).verify('outgoing',values),/host list/);
    assert.equal(await adapter.verify('outgoing',values),true);
    assert.equal(captured.length,0);
    const result=await adapter.send(values,{from:'sender@example.test',to:'recipient@example.test',subject:'Fixture mail',body:'Local SMTP payload',messageId:'<fixture@cargo.local>'});
    assert.deepEqual(result,{accepted:1,rejected:0});
    assert.equal(captured.length,1);
    assert.match(captured[0],/To: recipient@example\.test/);
    assert.match(captured[0],/Local SMTP payload/);
  } finally {
    for(const socket of sockets)socket.destroy();
    await new Promise(resolve=>server.close(resolve));
  }
});
