// activeTab grants access only after the user selects the OS tab.
chrome.action.onClicked.addListener(async tab => {
  const [{result}] = await chrome.scripting.executeScript({
    target: {tabId: tab.id},
    func: () => location.pathname === '/send' && !!document.getElementById('feishu-content-refresh')
  });
  if (result) await chrome.storage.session.set({osTab: tab.id});
  await chrome.action.setBadgeText({tabId: tab.id, text: result ? 'OK' : '×'});
});

async function requestRefresh() {
  const {osTab} = await chrome.storage.session.get('osTab');
  if (osTab == null) throw Error();
  const [{result}] = await chrome.scripting.executeScript({
    target: {tabId: osTab},
    func: () => {
      const button = document.getElementById('feishu-content-refresh');
      if (location.pathname !== '/send' || !button) return false;
      if (!button.disabled) button.click();
      return true;
    }
  });
  if (!result) throw Error();
  const tab = await chrome.tabs.update(osTab, {active: true});
  await chrome.windows.update(tab.windowId, {focused: true});
  return true;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message !== 'refresh' || sender.frameId !== 0 || !sender.url) return;
  const url = new URL(sender.url);
  if (url.origin + url.pathname !== 'https://ecnquz8up1ik.feishu.cn/wiki/YkCTwvL28ipFLEkrDwJcSzs3npU'
    || url.searchParams.get('sheet') !== '23RYqX') return;
  requestRefresh().then(reply, () => reply(false));
  return true;
});
