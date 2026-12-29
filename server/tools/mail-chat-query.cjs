// Calls only the existing fixed read-only launcher. No shell, SMTP or mailbox credentials.
const { spawn } = require('node:child_process');
const MAILBOXES = Object.freeze(['marketing@bilthardusa.com','family@thevivatrees.com','marketing@weizeus.com']);
function selectMailbox(value) {
  if(typeof value!=='string' || !value.trim()) throw Error('MAILBOX_REQUIRED');
  const input=value.trim().toLowerCase();
  if(input===MAILBOXES[0] || input.replace(/[\s_-]/g,'')==='bilthard') return MAILBOXES[0];
  if(input===MAILBOXES[1] || input==='vivatrees') return MAILBOXES[1];
  if(input===MAILBOXES[2] || input==='weize') return MAILBOXES[2];
  throw Error('MAILBOX_NOT_ALLOWED');
}
function validateQuery(q) {
  if (!q || typeof q!=='object' || Array.isArray(q) || q.source !== 'imap' || Object.keys(q).some(k=>!['mailbox','peer','source','since','until','offset','limit'].includes(k))) throw Error('INVALID_QUERY');
  const mailbox=selectMailbox(q.mailbox);
  if (!Number.isSafeInteger(q.limit) || q.limit<1 || q.limit>20) throw Error('INVALID_QUERY');
  if (typeof q.peer!=='string' || q.peer.length>254 || !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(q.peer)) throw Error('INVALID_QUERY');
  if(!Number.isSafeInteger(q.offset) || q.offset<0 || q.offset>10000) throw Error('INVALID_QUERY');
  for(const k of ['since','until']) if(q[k]!==undefined && (typeof q[k]!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(q[k]) || !Number.isFinite(Date.parse(q[k])) || new Date(q[k]).toISOString().slice(0,10)!==q[k])) throw Error('INVALID_QUERY');
  if(q.since && q.until && q.since>q.until) throw Error('INVALID_QUERY');
  return {...q,mailbox,peer:q.peer.toLowerCase()};
}
function readMail(query, spawnProcess=spawn) {
  return new Promise(resolve=>{
    let stdout='',bytes=0,tooLarge=false,settled=false;
    const finish=value=>{if(!settled){settled=true;resolve(value);}};
    const selected=validateQuery(query);
    const child=spawnProcess('/usr/bin/sudo',['-n','-u','kolapp','/usr/local/bin/kol-query-selected-mail'],{
      stdio:['pipe','pipe','ignore'],env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8'},timeout:1805000,killSignal:'SIGTERM'
    });
    child.on('error',()=>finish({ok:false,error:'MAIL_QUERY_UNAVAILABLE'}));
    child.stdin.on('error',()=>{});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      bytes+=Buffer.byteLength(chunk);
      if(bytes>950000){tooLarge=true;child.kill();}else stdout+=chunk;
    });
    child.on('close',code=>{
      if(tooLarge) return finish({ok:false,error:'RESULT_TOO_LARGE_USE_SMALLER_LIMIT'});
      if(code!==0) return finish({ok:false,error:'MAIL_QUERY_FAILED'});
      try {
        const parsed=JSON.parse(stdout);
        if(parsed.ok!==true || !parsed.data || parsed.data.mailbox!==selected.mailbox || parsed.data.peer!==selected.peer) throw Error();
        delete parsed.data.indexPath;
        finish(parsed);
      }catch{finish({ok:false,error:'INVALID_MAIL_RESULT'});}
    });
    child.stdin.end(JSON.stringify(selected));
  });
}
module.exports={MAILBOXES,selectMailbox,validateQuery,readMail};
