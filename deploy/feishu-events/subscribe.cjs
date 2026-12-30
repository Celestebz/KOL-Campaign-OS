'use strict';
// Run once with the independent receiver's credentials, never the main application's.
async function request(path, options) {
  const response = await fetch('https://open.feishu.cn/open-apis/' + path,
    { redirect: 'error', signal: AbortSignal.timeout(15000), ...options });
  const data = await response.json();
  if (!response.ok || data.code !== 0) {
    console.error('Feishu API status', response.status, Number(data.code));
    throw Error();
  }
  return data;
}

async function main() {
  const auth = await request('auth/v3/tenant_access_token/internal', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: process.env.FEISHU_EVENTS_ID, app_secret: process.env.FEISHU_EVENTS_SECRET })
  });
  const headers = { Authorization: 'Bearer ' + auth.tenant_access_token };
  const wiki = await request('wiki/v2/spaces/get_node?token=YkCTwvL28ipFLEkrDwJcSzs3npU', { headers });
  const node = wiki.data.node;
  if (node.obj_type !== 'sheet' || !node.obj_token) throw Error();
  const file = encodeURIComponent(node.obj_token);
  const meta = await request('sheets/v3/spreadsheets/' + file + '/sheets/23RYqX', { headers });
  if (meta.data.sheet.title !== '内容区') throw Error();
  console.log('target confirmed', meta.data.sheet.grid_properties.column_count);
  const area = await request('sheets/v2/spreadsheets/' + file + '/values/23RYqX!S1:U1?valueRenderOption=Formula', { headers });
  const row = area.data.valueRange.values[0] || [];
  console.log('control cells occupied:', row.filter(v => v != null && v !== '').length);
  if (process.argv.includes('--subscribe')) {
    await request('drive/v1/files/' + file + '/subscribe?file_type=sheet', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}'
    });
    console.log('subscribed');
  }
}
main().catch(() => { console.error('check failed'); process.exitCode = 1; });
