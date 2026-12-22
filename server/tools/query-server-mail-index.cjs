#!/usr/bin/env node
// Only the reviewed launcher supplies owner/mailbox. Stdin cannot change scope.
const { runMailIndexCommand, reportCommandError } = require('../services/mailIndexCommand');
async function main() { return runMailIndexCommand({ mode: 'server' }); }
if (require.main === module) main().catch(reportCommandError);
module.exports = { main };
