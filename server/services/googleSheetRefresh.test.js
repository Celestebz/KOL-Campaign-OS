const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {createGoogleRefresh,install} = require('./googleSheetRefresh');
const {requireCurrentUserId} = require('../utils/requestContext');
const secret=crypto.randomBytes(32).toString('hex');
const config={id:'sample',gid:1,owner:12,secret};
const link='https://youtu.be/ABCDEFGHIJK';
function fixture() {
  const calls=[];
  const run=createGoogleRefresh({connections:[config],fetchStats:async url=>{
    calls.push([url,requireCurrentUserId()]);
    return {play_count:30,like_count:0,comment_count:null};
  }});
  const req=(opts={})=>{
    const payload=JSON.stringify({id:'sample',gid:1,mode:'selected',links:[link],time:Date.now(),nonce:crypto.randomUUID(),...opts});
    return {body:{payload,signature:crypto.createHmac('sha256',secret).update(payload).digest('hex')}};
  };
  const send=r=>run(r,{set(){},sendStatus:n=>n,json:d=>d});
  return {req,send,calls};
}
test('signed request isolated to configured user and unique supported videos',async()=>{
  const {req,send,calls}=fixture();
  const r=req({links:[link,link,'https://example.com/']});
  assert.deepEqual((await send(r)).stats,[[30,0,null],[30,0,null],null]);
  assert.equal(await send(r),409);
  assert.deepEqual(calls,[[link,12]]);
});
test('no billing for verification, invalid scope, stale, tampered or oversized requests',async()=>{
  const {req,send,calls}=fixture();
  assert.deepEqual((await send(req({mode:'verify',links:[]}))).stats,[]);
  for(const options of [{gid:3},{id:'unknown'},{time:0},{mode:'verify'},{links:Array(10).fill(link)}]){
    assert.ok([400,403].includes(await send(req(options))));
  }
  const r=req();r.body.payload+=' ';
  assert.equal(await send(r),403);
  assert.equal(calls.length,0);
});
test('no endpoint registered without configuration',()=>{
  if(!process.env.KOL_GOOGLE_SHEETS) install({post:()=>assert.fail()});
});
