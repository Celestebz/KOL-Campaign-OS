const button = document.createElement('button');
button.textContent = '↻ 刷新全部视频数据';
button.style.cssText = 'position:fixed;right:90px;bottom:48px;z-index:99999;background:#1456d9;color:white;padding:9px 16px;border:none;border-radius:8px;cursor:pointer;box-shadow:0 2px 8px #0002';
function visible() {
  return location.pathname === '/wiki/YkCTwvL28ipFLEkrDwJcSzs3npU'
    && new URL(location.href).searchParams.get('sheet') === '23RYqX';
}
function show() {
  if (!visible()) button.remove();
  else if (!button.isConnected) document.body.append(button);
}
show();
window.navigation?.addEventListener('currententrychange', show);
window.addEventListener('popstate', show);
button.onclick = async event => {
  if (!event.isTrusted || !visible() || button.disabled) return;
  button.disabled = true;
  try {
    if (!await chrome.runtime.sendMessage('refresh')) {
      alert('请打开 KOL Campaign OS 的内容分析页，点击 Chrome 工具栏中的刷新扩展，显示 OK 后保持该页打开。');
    }
  } finally { button.disabled = false; }
};
