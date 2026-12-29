const {test}=require('node:test'),assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {runSelectedMailIndex}=require('./query-selected-mail-index.cjs');
async function call(value,argv=['1']){
 let called;
 await runSelectedMailIndex({argv,input:Readable.from([JSON.stringify(value)])},{async run(options){let text='';for await(const b of options.input)text+=b;called={mode:options.mode,argv:options.argv,request:JSON.parse(text)};}});
 return called;
}
test('explicit selection maps each brand to the same fixed owner and strips mailbox from IMAP input',async()=>{
 for(const [mailbox,email] of [['BILT HARD','marketing@bilthardusa.com'],['Vivatrees','family@thevivatrees.com'],['WEIZE','marketing@weizeus.com']]){
  const result=await call({mailbox,peer:'creator@example.com'});
  assert.deepEqual(result,{mode:'server',argv:['1',email],request:{source:'imap',offset:0,limit:10,peer:'creator@example.com'}});
 }
});
test('missing mailbox, unlisted mailbox and tenant/path/command overrides fail before accessing OS settings',async()=>{
 for(const value of [{peer:'creator@example.com'},{mailbox:'other@weizeus.com',peer:'creator@example.com'},{mailbox:'Vivatrees',peer:'creator@example.com',owner:2},{mailbox:'Vivatrees',peer:'creator@example.com',indexPath:'/tmp/other'},{mailbox:'Vivatrees',peer:'creator@example.com',source:'all'}]) await assert.rejects(call(value));
 await assert.rejects(call({mailbox:'Vivatrees',peer:'creator@example.com'},['1','2']),{code:'INVALID_OPERATOR_SCOPE'});
});
