#!/usr/bin/env node
// Local operator tool; not registered in the server, HTTP routes or sudo launcher.
const { runMailIndexCommand, reportCommandError } = require('../services/mailIndexCommand');

async function main() {
  return runMailIndexCommand({ mode: 'local' });
}
if (require.main === module) main().catch(reportCommandError);
module.exports = { main };
