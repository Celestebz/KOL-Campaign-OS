const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const config=require('./WEIZE.example.json')[0];
const code=fs.readFileSync(__dirname+'/Code.gs','utf8');
for (const mode of ['刷新全部','刷新未获取','刷新已勾选']) {
  test(mode+' respects WEIZE mapping and selections',()=>{
    const grid=Array.from({length:5},()=>Array(22).fill(''));
    [11,12,13,14,16,20,21,22].forEach((n,i)=>grid[0][n-1]=config.headers[i]);
    grid[1][20]=mode;
    for(let i=1;i<=4;i++){
      grid[i][10]='url'+i; grid[i][19]=i!==2;
      grid[i][14]='formula';grid[i][9]=45000;
    }
    grid[1][11]=0;
    const sheet={
      getLastColumn:()=>22,getLastRow:()=>5,getSheetId:()=>config.gid,
      getRange:(n,m,h=1,w=1)=>({
        getSheet:()=>sheet,getRow:()=>n,getColumn:()=>m,getNumRows:()=>h,getNumColumns:()=>w,
        getValue:()=>grid[n-1][m-1],setValue:v=>{grid[n-1][m-1]=v;},
        getValues:()=>grid.slice(n-1,n-1+h).map(r=>r.slice(m-1,m-1+w)),
        getFormulas:()=>[Array(22).fill('')],uncheck:()=>{grid[n-1][m-1]=false;}
      })
    };
    const ctx=vm.createContext({SpreadsheetApp:{flush(){}},LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})}});
    vm.runInContext(code,ctx);
    ctx.configFor=()=>config;
    ctx.callKOL=(c,m,links)=>({stats:links.map(x=>x==='url4'?null:x==='url3'?[10,null,1]:[12,2,0])});
    ctx.manualRefresh({source:{getId:()=>config.id},range:sheet.getRange(2,21),value:mode});
    assert.equal(grid[1][11],mode==='刷新未获取'?0:12);
    assert.equal(grid[1][19],mode==='刷新未获取');
    assert.equal(grid[2][11],mode==='刷新已勾选'?'':12);
    assert.equal(grid[3][19],true);assert.equal(grid[4][19],true);
    assert.equal(grid[1][20],'待操作');
    assert.ok(grid.slice(1).every(r=>r[9]===45000&&r[14]==='formula'));
  });
}
