'use strict';
const { WSClient, EventDispatcher } = require('@larksuiteoapi/node-sdk');
const { FEISHU_EVENTS_ID: appId, FEISHU_EVENTS_SECRET: appSecret } = process.env;
if (!appId || !appSecret) process.exit(2);
const silent = () => {};
const logger = { fatal: silent, error: silent, warn: silent, info: silent, debug: silent, trace: silent };
const status = value => console.log('feishu-events:', value);
const eventDispatcher = new EventDispatcher({ logger }).register({
  'drive.file.edit_v1': async event => {
    if (event.file_type !== 'sheet' || !event.file_token) return;
    status('sheet-edit-received');
    const key = process.env.KOL_SHEET_EVENT_KEY;
    if (!key) return;
    // The dispatcher must acknowledge promptly, independently of a video batch.
    notify(key, event.file_token).catch(() => status('delivery-failed'));
  }
});
const client = new WSClient({
  appId, appSecret, logger, autoReconnect: true,
  onReady: () => status('connected'),
  onReconnecting: () => status('reconnecting'),
  onReconnected: () => status('connected'),
  onError: () => { status('connection-error'); process.exit(1); }
});
client.start({ eventDispatcher }).catch(() => { status('startup-error'); process.exit(1); });

async function notify(key, file) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 2000 * attempt));
    try {
      const res = await fetch('http://127.0.0.1:5001/internal/feishu-edit', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify({ file })
      });
      if (res.ok) return;
    } catch { /* transient restart */ }
  }
  throw Error('delivery failed');
}
