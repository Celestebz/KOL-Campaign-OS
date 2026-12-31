// Standalone project, owned by the operator. Store configuration in Script Properties.
function configFor(id, gid) {
  const p = PropertiesService.getScriptProperties();
  const c = JSON.parse(p.getProperty('connections') || '[]').find(x => x.id === id && x.gid === gid);
  if (!c || !/^https:\/\/[a-z0-9.-]+$/i.test(c.origin) || !c.secret || c.secret.length < 32)
    throw Error('请先配置连接');
  const cols = [c.link,c.views,c.likes,c.comments,c.updated,c.check,c.command,c.status];
  if (new Set(cols).size !== cols.length || !cols.every(n=>Number.isInteger(n)&&n>0)) throw Error('列配置无效');
  return c;
}
function callKOL(c, mode, links) {
  const payload = JSON.stringify({id:c.id,gid:c.gid,time:Date.now(),nonce:Utilities.getUuid(),mode,links});
  const signature = Utilities.computeHmacSha256Signature(payload,c.secret,Utilities.Charset.UTF_8)
    .map(n=>('0'+(n&255).toString(16)).slice(-2)).join('');
  const r = UrlFetchApp.fetch(c.origin+'/api/google-sheets/manual-stats',{
    method:'post',contentType:'application/json',payload:JSON.stringify({payload,signature}),
    followRedirects:false,muteHttpExceptions:true
  });
  if (r.getResponseCode()!==200) throw Error('连接失败');
  const result=JSON.parse(r.getContentText());
  if (!Array.isArray(result.stats)||result.stats.length!==links.length) throw Error('返回异常');
  return result;
}
function validateSheet(sheet,c) {
  const h=sheet.getRange(1,1,1,sheet.getLastColumn()).getValues()[0];
  if (![c.link,c.views,c.likes,c.comments,c.updated,c.check,c.command,c.status]
      .every((v,i)=>h[v-1]===c.headers[i])) throw Error('表头变更');
}
function installRefresh() {
  const configs=JSON.parse(PropertiesService.getScriptProperties().getProperty('connections') || '[]');
  if (!configs.length) throw Error('未配置');
  for (const item of configs) {
    const c=configFor(item.id,item.gid);
    const book=SpreadsheetApp.openById(c.id);
    const sheet=book.getSheets().find(s=>s.getSheetId()===c.gid);
    validateSheet(sheet,c);
    callKOL(c,'verify',[]);
    if (!ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()==='manualRefresh' && t.getTriggerSourceId()===c.id))
      ScriptApp.newTrigger('manualRefresh').forSpreadsheet(book).onEdit().create();
    sheet.getRange(2,c.command).setValue('待操作');
    sheet.getRange(2,c.status).setValue('已连接 · 待操作');
  }
}
function manualRefresh(e) {
  const modes={'刷新全部':'all','刷新已勾选':'selected','刷新未获取':'missing'};
  if (!e || !Object.prototype.hasOwnProperty.call(modes,e.value) || e.range.getRow()!==2 ||
      e.range.getNumRows()!==1 || e.range.getNumColumns()!==1) return;
  const sheet=e.range.getSheet();
  const c=configFor(e.source.getId(),sheet.getSheetId());
  if (e.range.getColumn()!==c.command) return;
  const lock=LockService.getScriptLock();
  if (!lock.tryLock(1000)) {
    if(e.range.getValue()===e.value) e.range.setValue('待操作');
    return;
  }
  const status=sheet.getRange(2,c.status), mode=modes[e.value], started=Date.now();
  let ok=0,failed=0,partial=0;
  try {
    validateSheet(sheet,c);
    if(e.range.getValue()!==e.value)return;
    e.range.setValue('待操作');
    status.setValue('正在刷新，请勿排序或插入行');
    SpreadsheetApp.flush();
    const width=sheet.getLastColumn();
    const wanted=r=>mode==='all'||(mode==='selected'?r[c.check-1]===true:r[c.views-1]==='');
    const groups=new Map();
    sheet.getRange(2,1,sheet.getLastRow()-1,width).getValues().forEach((row,i)=>{
      const url=String(row[c.link-1]||'').trim();
      if(!wanted(row)||!url)return;
      if(!groups.has(url))groups.set(url,[]);
      groups.get(url).push({n:i+2,marked:row[c.check-1]===true});
    });
    const urls=[...groups.keys()];
    for(let start=0;start<urls.length;start+=9){
      if(Date.now()-started>225000)throw Error('超时');
      const links=urls.slice(start,start+9);
      const result=callKOL(c,mode,links);
      validateSheet(sheet,c);
      links.forEach((url,i)=>groups.get(url).forEach(({n,marked})=>{
        const range=sheet.getRange(n,1,1,width);
        const row=range.getValues()[0], formulas=range.getFormulas()[0];
        const values=result.stats[i], cols=[c.views,c.likes,c.comments];
        if(!values||!wanted(row)||String(row[c.link-1]).trim()!==url||
          formulas[c.updated-1]||formulas[c.check-1]){failed++;return;}
        const valid=cols.map((col,k)=>!formulas[col-1]&&Number.isSafeInteger(values[k])&&values[k]>=0);
        if(!valid.some(Boolean)){failed++;return;}
        cols.forEach((col,k)=>{if(valid[k])sheet.getRange(n,col).setValue(values[k]);});
        if(!valid.every(Boolean)){partial++;return;}
        sheet.getRange(n,c.updated).setValue(new Date());
        SpreadsheetApp.flush();
        const saved=range.getValues()[0];
        if(String(saved[c.link-1]).trim()!==url||!cols.every((col,k)=>saved[col-1]===values[k])||
           !(saved[c.updated-1] instanceof Date)){failed++;return;}
        if(marked && saved[c.check-1]===true)sheet.getRange(n,c.check).uncheck();
        ok++;
      }));
      if(result.stop)throw Error('额度或授权异常');
      status.setValue('已处理 '+(ok+failed+partial)+' 行');
    }
    status.setValue('成功 '+ok+' · 部分 '+partial+' · 失败 '+failed);
  } catch(err) {
    status.setValue('已中断 · 成功 '+ok+'，请检查连接和表头');
  } finally {SpreadsheetApp.flush();lock.releaseLock();}
}
