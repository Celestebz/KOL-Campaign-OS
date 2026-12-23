#!/usr/bin/env node
// Owner comes only from the root-owned launcher. Stdin selects one reviewed mailbox.
const { Readable } = require('node:stream');
const { validateQuery } = require('./mail-chat-query.cjs');
const fail=code=>Object.assign(new Error(code),{code});
async function runSelectedMailIndex(options={},dependencies={}) {
  const argv=options.argv || process.argv.slice(2), input=options.input || process.stdin;
  if(argv.length!==1 || !/^[1-9]\d{0,9}$/.test(argv[0])) throw fail('INVALID_OPERATOR_SCOPE');
  let text='';
  for await(const chunk of input) { text+=chunk; if(Buffer.byteLength(text)>4096) throw fail('INPUT_TOO_LARGE'); }
  let value;
  try {value=JSON.parse(text);} catch {throw fail('INVALID_JSON');}
  if(!value || typeof value!=='object' || Array.isArray(value)) throw fail('INVALID_QUERY');
  let selected;
  try {selected=validateQuery({source:'imap',offset:0,limit:10,...value});}
  catch(e){throw fail(/^[A-Z_]+$/.test(e.message)?e.message:'INVALID_QUERY');}
  const {mailbox,...request}=selected;
  const run=dependencies.run || require('../services/mailIndexCommand').runMailIndexCommand;
  return run({mode:'server',argv:[argv[0],mailbox],input:Readable.from([JSON.stringify(request)]),
    ...(options.stdout?{stdout:options.stdout}:{}),...(options.stderr?{stderr:options.stderr}:{})});
}
if(require.main===module) runSelectedMailIndex().catch(e=>{
  process.stderr.write(JSON.stringify({ok:false,error:/^[A-Z_]+$/.test(e.code||'')?e.code:'INDEX_QUERY_FAILED'})+'\n');
  process.exitCode=1;
});
module.exports={runSelectedMailIndex};
