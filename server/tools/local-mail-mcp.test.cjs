const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {TOOLS,normalizeQuery,readViaSsh,createMcpServer}=require('./local-mail-mcp.cjs');
const q={mailbox:'BILT HARD',peer:'thekraemerlife@outlook.com'};
test('only two read-only tools; mailbox required and scope overrides rejected',()=>{
 assert.equal(TOOLS.length,2);assert.ok(TOOLS.every(t=>t.annotations.readOnlyHint&&!t.annotations.destructiveHint));
 for(const input of [{peer:q.peer},{...q,mailbox:'other@weizeus.com'},{...q,owner:2},{...q,command:'id'},{...q,source:'imap'}])assert.throws(()=>normalizeQuery(input));
 assert.equal(normalizeQuery({...q,mailbox:'WEIZE'}).mailbox,'marketing@weizeus.com');
 assert.equal(normalizeQuery(q).mailbox,'marketing@bilthardusa.com');
});
test('SSH command fixed; data only stdin; scope mismatches fail closed',async()=>{
 let args,options,stdin='';
 const fake=(bin,a,o)=>{args=a;options=o;const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.kill=()=>{};
 child.stdin.on('data',c=>stdin+=c);child.stdin.on('finish',()=>{child.stdout.end(JSON.stringify({ok:true,data:{mailbox:'family@thevivatrees.com',peer:q.peer}}));setImmediate(()=>child.emit('close',0));});return child;};
 const result=await readViaSsh(normalizeQuery(q),fake);assert.equal(result.ok,false);assert.equal(result.error,'INVALID_MAIL_RESULT');
 assert.equal(args.at(-1),'sudo -n -u kolapp /usr/local/bin/kol-query-selected-mail');assert.equal(options.shell,false);assert.equal(options.stdio[2],'ignore');assert.ok(!args.includes(q.peer));assert.equal(JSON.parse(stdin).peer,q.peer);
});
test('real query receipt lifecycle, expiry and unsupported send tools',async()=>{
 let time=0,resolve;const handle=createMcpServer({now:()=>time,queryMail:()=>new Promise(r=>resolve=r)});
 let id=0;const call=(name,a)=>handle({jsonrpc:'2.0',id:++id,method:'tools/call',params:{name,arguments:a}});
 const unpack=r=>JSON.parse(r.result.content[0].text);
 assert.ok((await call('send_email',{})).error);
 const receipt=unpack(await call('query_mail_correspondence',q));assert.equal(receipt.status,'pending');
 assert.equal(unpack(await call('get_mail_query_result',{jobId:receipt.jobId})).status,'pending');
 assert.equal(unpack(await call('query_mail_correspondence',{...q,mailbox:'Vivatrees'})).error,'QUERY_BUSY_RETRY_LATER');
 resolve({ok:true,data:{total:16}});await new Promise(setImmediate);
 assert.equal(unpack(await call('get_mail_query_result',{jobId:receipt.jobId})).result.data.total,16);
 time=900001;assert.equal(unpack(await call('get_mail_query_result',{jobId:receipt.jobId})).error,'QUERY_NOT_FOUND_OR_EXPIRED');
});
