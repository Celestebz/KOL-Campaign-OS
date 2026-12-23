// Independent loopback-only API; nginx supplies publicly trusted TLS.
const http = require('node:http');
const { randomUUID, timingSafeEqual } = require('node:crypto');
const { readFileSync, statSync } = require('node:fs');
const { MAILBOXES, readMail, validateQuery } = require('./mail-chat-query.cjs');
const CONFIG = '/etc/kol-mail-chat/api.json';
const TTL_MS = 15 * 60 * 1000;
function createHandler({ secret, queryMail = readMail, now = Date.now } = {}) {
  if (!/^[a-f0-9]{64}$/.test(secret || '')) throw Error('INVALID_API_SECRET');
  const jobs = new Map(); let running = false;
  const cleanup = () => { for (const [id,job] of jobs) if (job.expires <= now()) jobs.delete(id); };
  return async function handle(req,res) {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json');
    const reply = (status,body) => { res.writeHead(status); res.end(JSON.stringify(body)); };
    const auth = Buffer.from(String(req.headers.authorization || ''));
    const expected = Buffer.from('Bearer '+secret);
    if (auth.length !== expected.length || !timingSafeEqual(auth,expected)) return reply(401,{error:'UNAUTHORIZED'});
    if (req.method !== 'POST' || !['/query','/result','/health'].includes(req.url)) return reply(404,{error:'NOT_FOUND'});
    try {
      cleanup();
      if(req.url==='/health') return reply(200,{ok:true,readOnly:true,mailboxes:MAILBOXES});
      let input='';
      for await (const chunk of req) { input+=chunk.toString('utf8'); if(Buffer.byteLength(input)>4096) return reply(413,{error:'TOO_LARGE'}); }
      const body=JSON.parse(input);
      if(!body || typeof body.subject!=='string' || body.subject.length>200 || !/^[A-Za-z0-9_.:@-]{1,200}$/.test(body.subject)) return reply(400,{error:'INVALID_SUBJECT'});
      if(req.url==='/query') {
        if(Object.keys(body).some(k=>!['subject','query'].includes(k))) return reply(400,{error:'INVALID_QUERY'});
        const id=randomUUID();
        const query=validateQuery(body.query);
        if(running || jobs.size>=30) return reply(429,{error:'QUERY_BUSY_RETRY_LATER'});
        jobs.set(id,{subject:body.subject,expires:now()+TTL_MS,status:'pending'}); running=true;
        const expiry=setTimeout(()=>jobs.delete(id),TTL_MS); expiry.unref();
        // The caller receives a receipt immediately; mail access never depends on an HTTP timeout.
        Promise.resolve().then(()=>queryMail(query)).then(result=>{
          const job=jobs.get(id); if(job) {job.status='complete';job.result=result;}
        },()=>{ const job=jobs.get(id);if(job){job.status='complete';job.result={ok:false,error:'MAIL_QUERY_FAILED'};} }).finally(()=>{running=false;});
        return reply(202,{jobId:id,status:'pending',mailbox:query.mailbox,expiresInSeconds:TTL_MS/1000});
      }
      if(Object.keys(body).some(k=>!['subject','jobId'].includes(k)) || typeof body.jobId!=='string') return reply(400,{error:'INVALID_JOB_ID'});
      const job=jobs.get(body.jobId);
      if(!job || job.subject!==body.subject) return reply(404,{error:'QUERY_NOT_FOUND_OR_EXPIRED'});
      return reply(200,{jobId:body.jobId,status:job.status,...(job.status==='complete'?{result:job.result}:{next:'Wait a few seconds and call get_mail_query_result again. Pending does not mean no messages.'})});
    }catch { return reply(400,{error:'INVALID_REQUEST'}); }
  };
}
function main() {
  const st=statSync(CONFIG);
  if(st.mode & 0o077) throw Error('UNSAFE_CONFIG_PERMISSIONS');
  const {secret}=JSON.parse(readFileSync(CONFIG,'utf8'));
  const server=http.createServer(createHandler({secret}));
  server.requestTimeout=15000; server.headersTimeout=10000;
  server.listen(5012,'127.0.0.1',()=>console.log('mail-chat-api listening on loopback'));
}
if(require.main===module) { try {main();} catch { console.error('mail-chat-api failed');process.exitCode=1; } }
module.exports={createHandler};
