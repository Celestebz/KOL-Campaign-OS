const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const http=require('node:http');
const {createHandler}=require('./mail-chat-api.cjs');
test('loopback API enforces authentication, scope, user isolation, busy limit and expiration',async()=>{
 const secret=randomBytes(32).toString('hex');let finish;let now=1000;
 const server=http.createServer(createHandler({secret,now:()=>now,queryMail:()=>new Promise(r=>finish=r)}));
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+server.address().port;
 const post=(path,body={},auth=secret)=>fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+auth},body:JSON.stringify(body)});
 try{
  assert.equal((await post('/health',{},'wrong')).status,401);
  assert.equal((await post('/health')).status,200);
  const body={subject:'owner',query:{mailbox:'Vivatrees',peer:'person@example.com',source:'imap',limit:10,offset:0}};
  assert.equal((await post('/query',{...body,query:{...body.query,owner:2}})).status,400);
  assert.equal((await post('/send',body)).status,404);
  const r=await post('/query',body);assert.equal(r.status,202);const {jobId}=await r.json();
  assert.equal((await post('/query',body)).status,429);
  assert.equal((await post('/result',{subject:'other',jobId})).status,404);
  assert.equal((await (await post('/result',{subject:'owner',jobId})).json()).status,'pending');
  finish({ok:true,data:{total:16}});await new Promise(r=>setImmediate(r));
  assert.equal((await (await post('/result',{subject:'owner',jobId})).json()).result.data.total,16);
  now+=900001;assert.equal((await post('/result',{subject:'owner',jobId})).status,404);
 }finally{await new Promise(r=>server.close(r));}
});
test('API requires an explicit mailbox and forwards each canonical selection separately',async()=>{
 const secret=randomBytes(32).toString('hex'),seen=[];
 const server=http.createServer(createHandler({secret,async queryMail(query){seen.push(query.mailbox);return {ok:true,data:{mailbox:query.mailbox}};}}));
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const post=async(body)=>fetch('http://127.0.0.1:'+server.address().port+'/query',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+secret},body:JSON.stringify(body)});
 const query={peer:'person@example.com',source:'imap',limit:1,offset:0};
 try{
  assert.equal((await post({subject:'owner',query})).status,400);
  for(const mailbox of ['BILT HARD','Vivatrees','WEIZE']){const r=await post({subject:'owner',query:{...query,mailbox}});assert.equal(r.status,202);await r.json();await new Promise(r=>setImmediate(r));}
  assert.deepEqual(seen,['marketing@bilthardusa.com','family@thevivatrees.com','marketing@weizeus.com']);
  assert.equal((await post({subject:'owner',query:{...query,mailbox:'all'}})).status,400);
 }finally{await new Promise(r=>server.close(r));}
});
