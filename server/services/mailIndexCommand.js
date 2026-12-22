// Operator CLI implementation shared by the local and fixed-scope server tools.
const { QueryError, address } = require('./emailCorrespondenceReader');
const { readInput, loadMailbox } = require('../tools/read-email-correspondence.cjs');
const { MailAddressIndexStore } = require('./mailAddressIndexStore');
const { queryLocalMail } = require('./localMailAddressIndex');

const SERVER_ENV = '/etc/kol-campaign-os/kol-campaign-os.env';
const SERVER_INDEX = '/var/lib/kol-campaign-os/mail-address-index';

async function runMailIndexCommand(options = {}, dependencies = {}) {
  const { mode = 'local', argv = process.argv.slice(2), input = process.stdin,
    stdout = process.stdout, stderr = process.stderr } = options;
  const environment = dependencies.environment || process.env;
  if (!['local', 'server'].includes(mode)) throw new QueryError('INVALID_INDEX_MODE');
  if (mode === 'local' && environment.NODE_ENV === 'production') throw new QueryError('LOCAL_TOOL_ONLY');
  if (mode === 'server' && environment.NODE_ENV !== 'production') throw new QueryError('SERVER_ENVIRONMENT_REQUIRED');
  const [owner, mailboxArg, ...extra] = argv;
  if (!/^[1-9]\d{0,9}$/.test(owner || '') || extra.length) throw new QueryError('INVALID_OPERATOR_SCOPE');
  const mailbox = address(mailboxArg), request = await readInput(input);
  if (mode === 'server') {
    // Fail closed instead of falling back to a release-local .env file.
    const loaded = (dependencies.loadEnvironment || (file => require('dotenv').config({ path: file, override: true })))(SERVER_ENV);
    if (loaded?.error) throw new QueryError('SERVER_ENVIRONMENT_UNAVAILABLE');
  }
  const settings = await (dependencies.loadMailbox || loadMailbox)(Number(owner), mailbox);
  if (!settings.imap_host || !settings.password || ![true, 1].includes(settings.imap_secure)) throw new QueryError('SECURE_IMAP_REQUIRED');
  const Store = dependencies.Store || MailAddressIndexStore;
  const store = new Store({ scope: { ownerUserId: Number(owner), mailboxId: settings.id,
    mailbox, host: settings.imap_host, port: Number(settings.imap_port) || 993 },
    directory: mode === 'server' ? SERVER_INDEX : environment.KOL_LOCAL_MAIL_INDEX_DIR });
  const createClient = () => {
    const ImapFlow = dependencies.ImapFlow || require('imapflow').ImapFlow;
    const client = new ImapFlow({ host: settings.imap_host, port: Number(settings.imap_port) || 993,
      secure: true, auth: { user: settings.username, pass: settings.password }, logger: false,
      disableAutoIdle: true, disableBinary: true, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 120000 });
    client.on('error', () => {}); return client;
  };
  let lastProgress = 0;
  try {
    const data = await (dependencies.query || queryLocalMail)({ store, createClient, request,
      onProgress(event) {
        if (event.event === 'folder-complete' || Date.now() - lastProgress > 5000) {
          stderr.write(JSON.stringify(event) + '\n'); lastProgress = Date.now();
        }
      } });
    stdout.write(JSON.stringify({ ok: true, data }) + '\n');
    return data;
  } finally { store.close(); }
}

function reportCommandError(error) {
  process.stderr.write(JSON.stringify({ ok: false, error: error instanceof QueryError ? error.code : 'INDEX_QUERY_FAILED' }) + '\n');
  process.exitCode = 1;
}

module.exports = { runMailIndexCommand, reportCommandError, SERVER_ENV, SERVER_INDEX };
