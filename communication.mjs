import { transaction } from './db.mjs';

const fail=(status,message)=>{const error=new Error(message);error.status=status;throw error;};
const now=()=>new Date().toISOString();
const validDate=value=>{if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const d=new Date(value+'T00:00:00Z');return !Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===value;};
const text=(value,name,max=10000)=>{if(typeof value!=='string'||!value.trim()||value.length>max)fail(422,`${name} must contain 1–${max} characters.`);return value.trim();};
const version=(row,value)=>{if(!Number.isInteger(value)||row.version!==value)fail(409,'This item changed. Reload before trying again.');};

export function createCommunication(db){
  db.exec(`CREATE TABLE IF NOT EXISTS comm_channels(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL REFERENCES users(id),name TEXT NOT NULL,name_key TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'channel',created_at TEXT NOT NULL,UNIQUE(user_id,name_key));
    CREATE TABLE IF NOT EXISTS comm_messages(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL REFERENCES users(id),channel_id INTEGER REFERENCES comm_channels(id),record_id INTEGER REFERENCES records(id),body TEXT NOT NULL,created_at TEXT NOT NULL,read_at TEXT,starred INTEGER NOT NULL DEFAULT 0,version INTEGER NOT NULL DEFAULT 1,CHECK(channel_id IS NOT NULL OR record_id IS NOT NULL));
    CREATE INDEX IF NOT EXISTS comm_messages_owner ON comm_messages(user_id,read_at,starred,id);
    CREATE TABLE IF NOT EXISTS comm_activities(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL REFERENCES users(id),record_id INTEGER NOT NULL REFERENCES records(id),activity_type TEXT NOT NULL,summary TEXT NOT NULL,due_date TEXT NOT NULL,done_at TEXT,created_at TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1);
    CREATE INDEX IF NOT EXISTS comm_activities_due ON comm_activities(user_id,done_at,due_date);
    CREATE TABLE IF NOT EXISTS comm_followers(user_id INTEGER NOT NULL REFERENCES users(id),record_id INTEGER NOT NULL REFERENCES records(id),created_at TEXT NOT NULL,PRIMARY KEY(user_id,record_id));`);
  const seed=user=>{for(const [name,key,kind]of [['general','general','channel'],['My notes','my-notes','personal']])db.prepare('INSERT OR IGNORE INTO comm_channels(user_id,name,name_key,kind,created_at) VALUES(?,?,?,?,?)').run(user.id,name,key,kind,now());};
  const message=row=>row&&({id:row.id,body:row.body,createdAt:row.created_at,read:!!row.read_at,starred:!!row.starred,version:row.version,channelId:row.channel_id,channel:row.channel,recordId:row.record_id,model:row.model,recordNumber:row.record_number});
  const activity=row=>row&&({id:row.id,type:row.activity_type,summary:row.summary,dueDate:row.due_date,done:!!row.done_at,doneAt:row.done_at,createdAt:row.created_at,version:row.version,recordId:row.record_id,model:row.model,recordNumber:row.record_number});
  const messageQuery="SELECT m.*,c.name AS channel,r.model,r.number AS record_number FROM comm_messages m LEFT JOIN comm_channels c ON c.id=m.channel_id LEFT JOIN records r ON r.id=m.record_id";
  const activityQuery='SELECT a.*,r.model,r.number AS record_number FROM comm_activities a JOIN records r ON r.id=a.record_id';
  return async ({path,url,req,user,send,readBody,find,audit})=>{
    if(!path.startsWith('/api/communication/'))return false;
    seed(user);
    const ref=(input,{active=false}={})=>{if(!input||typeof input.model!=='string'||!/^[a-z0-9_]+$/.test(input.model)||!Number.isInteger(input.id)||input.id<1)fail(422,'Choose a saved local record.');const record=find(input.model,input.id);if(active&&record.archived)fail(409,'Archived records are read-only.');return record;};
    const ownMessage=id=>{const row=db.prepare(messageQuery+' WHERE m.id=? AND m.user_id=?').get(id,user.id);if(!row)fail(404,'Message not found.');return row;};
    const ownActivity=id=>{const row=db.prepare(activityQuery+' WHERE a.id=? AND a.user_id=?').get(id,user.id);if(!row)fail(404,'Activity not found.');return row;};
    if(path==='/api/communication/summary'&&req.method==='GET'){
      const today=url.searchParams.get('today')||now().slice(0,10);if(!validDate(today))fail(422,'Use a valid local date.');
      const counts=db.prepare('SELECT SUM(CASE WHEN read_at IS NULL THEN 1 ELSE 0 END) AS unread,SUM(starred) AS starred FROM comm_messages WHERE user_id=?').get(user.id);
      send(200,{unread:counts.unread||0,starred:counts.starred||0,dueActivities:db.prepare('SELECT COUNT(*) AS n FROM comm_activities WHERE user_id=? AND done_at IS NULL AND due_date<=?').get(user.id,today).n,scheduledActivities:db.prepare('SELECT COUNT(*) AS n FROM comm_activities WHERE user_id=? AND done_at IS NULL').get(user.id).n,followingRecords:db.prepare('SELECT COUNT(*) AS n FROM comm_followers WHERE user_id=?').get(user.id).n});return true;
    }
    if(path==='/api/communication/channels'){
      if(req.method==='GET'){send(200,{channels:db.prepare('SELECT id,name,kind FROM comm_channels WHERE user_id=? ORDER BY kind,name').all(user.id)});return true;}
      if(req.method==='POST'){const body=await readBody(req),name=text(body.name,'Channel name',80),key=name.toLowerCase();if(db.prepare('SELECT id FROM comm_channels WHERE user_id=? AND (name_key=? OR lower(name)=?)').get(user.id,key,key))fail(409,'A local channel with this name already exists.');const result=db.prepare('INSERT INTO comm_channels(user_id,name,name_key,created_at) VALUES(?,?,?,?)').run(user.id,name,key,now());send(201,{id:Number(result.lastInsertRowid),name,kind:'channel'});return true;}
    }
    if(path==='/api/communication/messages/read-all'&&req.method==='POST'){
      const body=await readBody(req);let clause='',args=[now(),user.id];
      if(body.channelId!=null){if(!db.prepare('SELECT id FROM comm_channels WHERE id=? AND user_id=?').get(body.channelId,user.id))fail(404,'Channel not found.');clause=' AND channel_id=?';args.push(body.channelId);}
      const result=db.prepare('UPDATE comm_messages SET read_at=?,version=version+1 WHERE user_id=? AND read_at IS NULL'+clause).run(...args);send(200,{updated:result.changes});return true;
    }
    if(path==='/api/communication/messages'){
      if(req.method==='GET'){
        const page=Math.max(1,parseInt(url.searchParams.get('page'))||1),limit=Math.max(1,Math.min(200,parseInt(url.searchParams.get('limit'))||80)),box=url.searchParams.get('box')||'history',args=[user.id];let clause='m.user_id=?';
        if(url.searchParams.has('channelId')){const channelId=Number(url.searchParams.get('channelId'));if(!db.prepare('SELECT id FROM comm_channels WHERE id=? AND user_id=?').get(channelId,user.id))fail(404,'Channel not found.');clause+=' AND m.channel_id=?';args.push(channelId);}
        else if(box==='inbox')clause+=' AND m.read_at IS NULL';else if(box==='starred')clause+=' AND m.starred=1';else if(box==='history')clause+=' AND m.read_at IS NOT NULL';else fail(422,'Unknown mailbox.');
        const total=db.prepare('SELECT COUNT(*) AS n FROM comm_messages m WHERE '+clause).get(...args).n;
        send(200,{messages:db.prepare(messageQuery+' WHERE '+clause+' ORDER BY m.id DESC LIMIT ? OFFSET ?').all(...args,limit,(page-1)*limit).map(message),total,page,limit});return true;
      }
      if(req.method==='POST'){
        const body=await readBody(req),content=text(body.body,'Message');let channelId=null,record=null;
        if(body.record)record=ref(body.record,{active:true});else{channelId=body.channelId;if(!Number.isInteger(channelId)||!db.prepare('SELECT id FROM comm_channels WHERE id=? AND user_id=?').get(channelId,user.id))fail(404,'Channel not found.');}
        const saved=transaction(db,()=>{const result=db.prepare('INSERT INTO comm_messages(user_id,channel_id,record_id,body,created_at,read_at) VALUES(?,?,?,?,?,?)').run(user.id,channelId,record?.id||null,content,now(),now());if(record)audit(record.id,user,'message',content);return ownMessage(Number(result.lastInsertRowid));});send(201,message(saved));return true;
      }
    }
    const messageAction=path.match(/^\/api\/communication\/messages\/(\d+)\/(read|star)$/);
    if(messageAction&&req.method==='POST'){
      const row=ownMessage(Number(messageAction[1])),body=await readBody(req);version(row,body.version);
      const key=messageAction[2]==='read'?'read':'starred';if(typeof body[key]!=='boolean')fail(422,`${key} must be true or false.`);
      const changed=db.prepare(`UPDATE comm_messages SET ${key==='read'?'read_at':'starred'}=?,version=version+1 WHERE id=? AND user_id=? AND version=?`).run(key==='read'?(body.read?now():null):Number(body.starred),row.id,user.id,row.version);
      if(!changed.changes)fail(409,'This message changed. Reload before trying again.');
      send(200,message(ownMessage(row.id)));return true;
    }
    const recordAction=path.match(/^\/api\/communication\/records\/([a-z0-9_]+)\/(\d+)(?:\/(follow))?$/);
    if(recordAction){
      const record=ref({model:recordAction[1],id:Number(recordAction[2])});
      if(req.method==='GET'&&!recordAction[3]){send(200,{following:!!db.prepare('SELECT 1 FROM comm_followers WHERE user_id=? AND record_id=?').get(user.id,record.id),followerCount:db.prepare('SELECT COUNT(*) AS n FROM comm_followers WHERE record_id=?').get(record.id).n,activities:db.prepare(activityQuery+' WHERE a.user_id=? AND a.record_id=? ORDER BY a.done_at IS NOT NULL,a.due_date,a.id').all(user.id,record.id).map(activity)});return true;}
      if(req.method==='POST'&&recordAction[3]==='follow'){const body=await readBody(req);if(typeof body.following!=='boolean')fail(422,'following must be true or false.');if(body.following)db.prepare('INSERT OR IGNORE INTO comm_followers(user_id,record_id,created_at) VALUES(?,?,?)').run(user.id,record.id,now());else db.prepare('DELETE FROM comm_followers WHERE user_id=? AND record_id=?').run(user.id,record.id);send(200,{following:body.following,followerCount:db.prepare('SELECT COUNT(*) AS n FROM comm_followers WHERE record_id=?').get(record.id).n});return true;}
    }
    if(path==='/api/communication/activities'){
      if(req.method==='GET'){
        const today=url.searchParams.get('today')||now().slice(0,10);if(!validDate(today))fail(422,'Use a valid local date.');
        const done=url.searchParams.get('done')==='1',due=url.searchParams.get('due')==='1',args=[user.id];let clause=`a.user_id=? AND a.done_at IS ${done?'NOT ':''}NULL`;
        if(due&&!done){clause+=' AND a.due_date<=?';args.push(today);}
        send(200,{activities:db.prepare(activityQuery+' WHERE '+clause+' ORDER BY a.due_date,a.id').all(...args).map(activity)});return true;
      }
      if(req.method==='POST'){
        const body=await readBody(req),record=ref(body.record,{active:true}),type=text(body.type,'Activity Type',100),summary=text(body.summary,'Summary',500);
        if(!validDate(body.dueDate))fail(422,'Choose a valid Due Date.');if(body.assignedTo!=null&&body.assignedTo!==user.id)fail(422,'Activities can only be assigned to the current local user.');if(body.complete!=null&&typeof body.complete!=='boolean')fail(422,'complete must be true or false.');
        const row=transaction(db,()=>{const result=db.prepare('INSERT INTO comm_activities(user_id,record_id,activity_type,summary,due_date,done_at,created_at) VALUES(?,?,?,?,?,?,?)').run(user.id,record.id,type,summary,body.dueDate,body.complete?now():null,now());audit(record.id,user,body.complete?'activity-done':'activity-scheduled',`${type}: ${summary} (due ${body.dueDate})`);return ownActivity(Number(result.lastInsertRowid));});send(201,activity(row));return true;
      }
    }
    const completed=path.match(/^\/api\/communication\/activities\/(\d+)\/complete$/);
    if(completed&&req.method==='POST'){
      const row=ownActivity(Number(completed[1])),body=await readBody(req);version(row,body.version);
      if(!row.done_at)transaction(db,()=>{const changed=db.prepare('UPDATE comm_activities SET done_at=?,version=version+1 WHERE id=? AND user_id=? AND version=?').run(now(),row.id,user.id,row.version);if(!changed.changes)fail(409,'This activity changed. Reload before trying again.');audit(row.record_id,user,'activity-done',`${row.activity_type}: ${row.summary}`);});send(200,activity(ownActivity(row.id)));return true;
    }
    fail(405,'This local communication action is not available.');
  };
}
