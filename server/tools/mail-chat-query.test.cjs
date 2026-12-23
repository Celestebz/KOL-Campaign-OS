const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {MAILBOXES,selectMailbox,validateQuery,readMail}=require('./mail-chat-query.cjs');
test('rejects operator scope, source and command overrides',()=>{
 const q={mailbox:'marketing@bilthardusa.com',peer:'person@example.com',source:'imap',limit:10,offset:0};assert.equal(validateQuery(q).source,'imap');
 for(const bad of [{...q,owner:2},{...q,command:'sh'},{...q,source:'all'},{...q,limit:100},{...q,offset:10001},{...q,since:'2026-02-30'},{...q,since:'2026-12-22',until:'2026-01-01'}])assert.throws(()=>validateQuery(bad));
});
test('fixed launcher receives only validated JSON on stdin and strips internal path',async()=>{
 const q={mailbox:'family@thevivatrees.com',peer:'person@example.com',source:'imap',limit:1,offset:0};let invoked;
 const result=await readMail(q,(file,args,options)=>{
  invoked={file,args,options};const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();
  child.stdin.on('data',b=>assert.deepEqual(JSON.parse(b),q));
  queueMicrotask(()=>{child.stdout.write(JSON.stringify({ok:true,data:{mailbox:q.mailbox,peer:q.peer,body:'中文邮件',indexPath:'/private'}}));child.emit('close',0);});return child;
 });
 assert.equal(result.data.body,'中文邮件');assert.equal(result.data.indexPath,undefined);
 assert.equal(invoked.file,'/usr/bin/sudo');assert.deepEqual(invoked.args,['-n','-u','kolapp','/usr/local/bin/kol-query-selected-mail']);assert.equal(invoked.options.shell,undefined);
});
test('selection is explicit, canonical and restricted to the two configured brands',()=>{
 assert.deepEqual(MAILBOXES,['marketing@bilthardusa.com','family@thevivatrees.com']);
 assert.equal(selectMailbox(' BILT HARD '),MAILBOXES[0]);assert.equal(selectMailbox('Vivatrees'),MAILBOXES[1]);
 for(const mailbox of [undefined,'','all','WEIZE','marketing@weizeus.com','other@example.com'])assert.throws(()=>selectMailbox(mailbox));
});
test('a mismatched mailbox result is rejected instead of returning another mailbox mail',async()=>{
 const result=await readMail({mailbox:'Vivatrees',peer:'person@example.com',source:'imap',limit:1,offset:0},()=>{
  const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();
  queueMicrotask(()=>{child.stdout.write(JSON.stringify({ok:true,data:{mailbox:MAILBOXES[0],peer:'person@example.com'}}));child.emit('close',0);});return child;
 });
 assert.deepEqual(result,{ok:false,error:'INVALID_MAIL_RESULT'});
});
