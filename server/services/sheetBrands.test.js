const test=require('node:test');
const assert=require('node:assert/strict');
const {refresh}=require('./contentRefresh');
const {mapping,validateArea,resolveSheet,input,queueByFile,subscribe,view}=require('./sheetBrands');
const header='内容编号 关联项目 达人 邮箱 产品线 产品 SKU 平台 内容类型 上线日期 内容链接 浏览量 点赞 评论 互动率 成效更新日期 数据来源 差异 质量备注 选择刷新 视频数据刷新 刷新状态'.split(' ');
const brand={...mapping(header),wiki:'test',sheetId:'test',file:'not-for-UI'};
const link='https://youtu.be/ABCDEFGHIJK';
function row(mark,views=''){
  const r=Array(22).fill('');
  r[9]=45001;r[10]=link;r[11]=views;r[14]='=L2';r[19]=mark;
  return r;
}
async function simulate(mode,rows,overrides={}){
  const data=[header.slice(),...rows];
  const job={done:0,updated:0,failed:[],partial:[]};
  const writes=[];
  let calls=0;
  await refresh({mode,brand,job,read:async()=>data,
    fetchStats:async()=>{calls++;return {published_at:'2026-01-01',play_count:0,like_count:5,comment_count:2};},
    write:async changes=>{for(const {cell,value} of changes){
      writes.push(cell);
      data[parseInt(cell.slice(1),10)-1][cell.charCodeAt(0)-65]=value;
    }},...overrides});
  return {job,writes,calls};
}
test('automatic content tab selection, domain and field isolation',()=>{
  const sheets=[{title:'资源库',sheet_id:'abc'},{title:'内容区',sheet_id:'def'}];
  assert.equal(resolveSheet(sheets,'abc'),sheets[1]);
  assert.throws(()=>resolveSheet([...sheets,{title:'内容区'}],'abc'));
  assert.throws(()=>input('test','https://evil.test/wiki/abcdefghijkl'));
  assert.deepEqual(brand.columns,[10,15,11,12,13]);
  assert.equal(view(brand).file,undefined);
  assert.throws(()=>mapping([...header,'点赞']));
  assert.throws(()=>validateArea(header,[[false,'待操作','已有业务内容']]));
  assert.throws(()=>validateArea(header,[[false,'待操作'],[false,'不可覆盖']]));
  assert.equal(validateArea(header,[[false,'待操作','待授权 · 尚未启用刷新']]),false);
});
test('WEIZE checks only marked rows and preserves release date and formula',async()=>{
  const rows=[row('☑'),row('☐'),row(true)];
  const {calls,writes}=await simulate('selected',rows);
  assert.equal(calls,1);
  assert.deepEqual(writes,['P2','L2','M2','N2','P4','L4','M4','N4','T2','T4']);
  assert.equal(rows[0][19],'☐');assert.equal(rows[2][19],false);
  assert.ok(rows.every(r=>r[9]===45001&&r[14]==='=L2'));
});
test('zero is not missing, all includes it, previews are free',async()=>{
  assert.equal((await simulate('missing',[row(false,0),row(false)])).job.updated,1);
  assert.equal((await simulate('all',[row(false,0),row(false)])).job.updated,2);
  for(const mode of ['selected','missing','all']){
    const t=await simulate(mode,[row(true)],{dryRun:true});
    assert.equal(t.calls,0);assert.equal(t.writes.length,0);
  }
});
test('failure, partial and formula keep selection and update date',async()=>{
  const a=row('☑');a[12]='=K2';
  const t=await simulate('all',[a]);
  assert.deepEqual(t.writes,['L2','N2']);
  assert.deepEqual(t.job.partial,[2]);
  const f=await simulate('selected',[row(true)],{fetchStats:async()=>{throw Error();}});
  assert.deepEqual(f.job.failed,[2]);assert.deepEqual(f.writes,[]);
});
test('independent events overlap safely and trailing notifications coalesce',async()=>{
  let resume;
  const wait=new Promise(resolve=>{resume=resolve;});
  const seen=[];
  const enqueue=queueByFile(async f=>{seen.push(f);if(f==='B')await wait;},1);
  enqueue('B');enqueue('B');enqueue('W');
  await new Promise(r=>setTimeout(r,20));
  assert.deepEqual(seen,['B','W']);
  enqueue('B');enqueue('B');resume();
  await new Promise(r=>setTimeout(r,20));
  assert.deepEqual(seen,['B','W','B']);
});
test('never subscribe to a mismatched document',async()=>{
  let hits=0;
  await assert.rejects(subscribe(brand,{app_id:'test',app_secret:'dummy'},async()=>{
    hits++;return {data:{node:{obj_type:'sheet',obj_token:'other'}}};
  }));
  assert.equal(hits,2);
});
test('shifted controls, moved metrics and duplicate header safety', async()=>{
  const h=header.slice(1), r=row('☑').slice(1);
  const data=[h,r];
  const opts={mode:'selected',brand,read:async()=>data,job:{updated:0,done:0,partial:[],failed:[]},
    fetchStats:async()=>({play_count:20,like_count:2,comment_count:0}),
    write:async changes=>changes.forEach(({cell,value})=>{r[cell.charCodeAt(0)-65]=value;})};
  const {locate}=require('./sheetBrands');
  assert.equal(locate(h).command,19);
  assert.equal(locate(h).status,20);
  assert.throws(()=>locate([...h,'刷新状态']));
  await refresh(opts);
  assert.equal(r[18],'☐');
  assert.deepEqual(r.slice(10,13),[20,2,0]);
  assert.equal(r[13],'=L2');
  r[18]='☑';
  await assert.rejects(refresh({...opts,fetchStats:async()=>{h.unshift('新增');return {};}}),/表头/);
});
