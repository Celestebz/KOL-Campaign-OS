'use strict';
const { WSClient, EventDispatcher } = require('@larksuiteoapi/node-sdk');
const { FEISHU_EVENTS_ID: appId, FEISHU_EVENTS_SECRET: appSecret } = process.env;
if (!appId || !appSecret) process.exit(2);
const silent = () => {};
const logger = { fatal: silent, error: silent, warn: silent, info: silent, debug: silent, trace: silent };
const status = value => console.log('feishu-events:', value);
const eventDispatcher = new EventDispatcher({ logger }).register({
  'drive.file.edit_v1': async event => {
    if (event.file_type === 'sheet') status('sheet-edit-received');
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
