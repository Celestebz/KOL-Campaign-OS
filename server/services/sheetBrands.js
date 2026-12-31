const { LABEL, IDLE } = require('./sheetCommand');
const { SELECT, cell, layout, letter } = require('./contentRefresh');
const PILOT = { name: 'BILTHARD', wiki: 'YkCTwvL28ipFLEkrDwJcSzs3npU', sheetId: '23RYqX',
  title: '内容区', columns: [4,9,10,11,12], type: 'published', enabled: true };

const controls = [SELECT,LABEL,'刷新状态'];
const api = 'https://open.feishu.cn/open-apis/';
function input(name, url) {
  const m = /^https:\/\/ecnquz8up1ik\.feishu\.cn\/wiki\/([\da-zA-Z]{10,64})(?:[?#].*)?$/.exec(String(url).trim());
  if (!m || typeof name !== 'string' || !name.trim() || name.length > 50) throw Error('请填写品牌和本企业的飞书知识库表格链接');
  return { name:name.trim(), wiki:m[1], sheetId:new URL(url).searchParams.get('sheet') };
}
function resolveSheet(sheets, id) {
  const usable = sheets.filter(s=>!s.hidden && ['内容区','已产出内容成效'].includes(s.title));
  const sheet = usable.find(s=>s.sheet_id===id) || (usable.length===1 && usable[0]);
  if (!sheet || !/^[a-zA-Z0-9]+$/.test(sheet.sheet_id)) throw Error('请打开「内容区」或「已产出内容成效」后复制链接');
  return sheet;
}
function mapping(header) {
  const h=header.map(x=>cell(x).replace(/\s/g,''));
  if (!h.includes('成效更新日期')) {
    const columns=layout(header);
    if (String(columns)!==String(PILOT.columns)) throw Error('仅支持 BILTHARD 或 WEIZE 表头');
    return { columns, type:'published' };
  }
  const columns=[/^(内容|视频)链接$/,/^成效更新日期$/,/^(浏览量|播放量)$/,/^点赞量?$/,/^评论量?$/].map(re=>{
    const matches=h.flatMap((v,i)=>re.test(v)?[i]:[]);
    if(matches.length!==1) throw Error('请检查表头的链接、成效更新日期、浏览量、点赞和评论');
    return matches[0];
  });
  return { columns, type:'updated' };
}
function locate(header) {
  const fields=mapping(header);
  if(fields.type!=='updated') throw Error('成效更新日期缺失');
  const [mark,command,status]=controls.map(label=>{
    const hits=header.flatMap((x,i)=>cell(x).replace(/\s/g,'')===label?[i]:[]);
    if(hits.length!==1)throw Error('控件表头缺失或重复');
    return hits[0];
  });
  return {...fields,mark,command,status};
}
function view(b) {
  const [link,date,...stats]=b.columns.map(letter);
  const updated=b.type==='updated';
  return { name:b.name, enabled:b.enabled, title:b.title, id:b.sheetId,
    url:'https://ecnquz8up1ik.feishu.cn/wiki/'+b.wiki+'?sheet='+b.sheetId,
    mapping:link+' 链接 → '+stats.join(' / ')+' · '+date+(updated?' 更新日期':' 发布时间'),
    controls:updated?(b.command==null?'按表头定位':letter(b.mark)+' 勾选 · '+letter(b.command)+'2 操作 · '+letter(b.status)+'2 状态'):'V 勾选 · T1 操作 · U1 状态' };
}
function validateArea(header, rows) {
  const names=controls.map((_,i)=>cell(header[19+i]));
  const fresh=names.every(x=>!x);
  if (!fresh && names.some((x,i)=>x!==controls[i])) throw Error('T–V 已被其他字段占用');
  for(const [i,r] of rows.entries()){
    const [mark,cmd,state]=r||[];
    if (cell(mark) && (fresh || ![true,false,'☑','☐'].includes(mark))) throw Error('T 列已有其他数据');
    if (i || fresh) {
      if(cell(cmd)||cell(state)) throw Error('U/V 列已占用');
    } else if (cell(cmd) !== IDLE || (cell(state) && !['待授权 · 尚未启用刷新','已连接 · 待操作','尚未刷新'].includes(cell(state)))) {
      throw Error('操作格非空闲或状态格已有数据');
    }
  }
  return fresh;
}
async function subscribe(brand, credentials, fetchJson) {
  if (!credentials.app_id || !credentials.app_secret) throw Error('长连接订阅身份未配置');
  const auth=await fetchJson(api+'auth/v3/tenant_access_token/internal',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(credentials),
    signal:AbortSignal.timeout(15000),redirect:'error'
  });
  const headers={Authorization:'Bearer '+auth.tenant_access_token,'Content-Type':'application/json'};
  const node=await fetchJson(api+'wiki/v2/spaces/get_node?token='+brand.wiki,
    {headers,signal:AbortSignal.timeout(15000)});
  if(node.data?.node?.obj_type!=='sheet'||node.data.node.obj_token!==brand.file) throw Error('两个应用的目标文档不一致');
  await fetchJson(api+'drive/v1/files/'+encodeURIComponent(brand.file)+'/subscribe?file_type=sheet',
    {method:'POST',headers,body:'{}',signal:AbortSignal.timeout(15000)});
}
// One trailing check per document. A slow brand never blocks another.
function queueByFile(check, delay=1200) {
  const states=new Map();
  return function enqueue(file) {
    const prior=states.get(file);
    if(prior){if(prior.running)prior.again=true;return;}
    const state={};
    states.set(file,state);
    setTimeout(async()=>{
      state.running=true;
      try { await check(file); }
      catch {console.warn('[sheet-command] check failed');}
      finally {states.delete(file);if(state.again)enqueue(file);}
    },delay);
  };
}
module.exports={locate,PILOT,controls,input,resolveSheet,mapping,view,validateArea,subscribe,queueByFile};
