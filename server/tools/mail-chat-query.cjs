// Calls only the existing fixed read-only launcher. No shell, SMTP or mailbox credentials.
const { spawn } = require('node:child_process');
const { validateRequest } = require('../services/emailCorrespondenceReader');
function validateQuery(q) {
  if (!q || q.source !== 'imap' || Object.keys(q).some(k=>!['peer','source','since','until','offset','limit'].includes(k))) throw Error('INVALID_QUERY');
  if (!Number.isSafeInteger(q.limit) || q.limit<1 || q.limit>20) throw Error('INVALID_QUERY');
  return validateRequest(q);
}
function readMail(query, spawnProcess=spawn) {
  return new Promise(resolve=>{
    let stdout='',bytes=0,tooLarge=false,settled=false;
    const finish=value=>{if(!settled){settled=true;resolve(value);}};
    const child=spawnProcess('/usr/bin/sudo',['-n','-u','kolapp','/usr/local/bin/kol-read-email-correspondence'],{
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
        if(parsed.ok!==true || !parsed.data) throw Error();
        delete parsed.data.indexPath;
        finish(parsed);
      }catch{finish({ok:false,error:'INVALID_MAIL_RESULT'});}
    });
    child.stdin.end(JSON.stringify(query));
  });
}
module.exports={validateQuery,readMail};
