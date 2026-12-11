// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var fs = require('fs').promises;
var path = require('path');
var storeModule = require('../lib/translationCredentialStore');

function parseClient(text, client) {
  if (typeof client !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_]{0,63}$/.test(client)) {
    throw new Error('The example client name must contain only letters, numbers and underscores.');
  }
  var prefix = 'AZURE_' + client.toUpperCase() + '_';
  var wanted = [prefix + 'KEY', prefix + 'ENDPOINT', prefix + 'LOCATION'];
  var values = Object.create(null);
  text.split(/\r?\n/).forEach(function(line) {
    var match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || !wanted.includes(match[1])) return;
    if (Object.prototype.hasOwnProperty.call(values, match[1])) {
      throw new Error('The example configuration contains a duplicate client setting.');
    }
    var value = match[2];
    if (value[0] === '"' || value[0] === "'") {
      var quoted = value.match(/^(['"])([^'"\\]*)\1\s*(?:#.*)?$/);
      if (!quoted) throw new Error('An example client setting has unsupported quoting.');
      value = quoted[2];
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    values[match[1]] = value;
  });
  if (wanted.some(function(name) { return !values[name]; })) {
    throw new Error('The example file is missing the selected client key, endpoint or location.');
  }
  return { key: values[prefix + 'KEY'], endpoint: values[prefix + 'ENDPOINT'], region: values[prefix + 'LOCATION'] };
}

async function run(args) {
  if (args.length !== 3) {
    throw new Error('Usage: node scripts/import-translation-credentials.js TENANT_ID CLIENT EXAMPLE_ENV_PATH');
  }
  var tenant = args[0], client = args[1], source = args[2];
  var file = await fs.open(source, 'r');
  var text;
  try {
    var stats = await file.stat();
    if (!stats.isFile() || stats.size > 1024 * 1024) throw new Error('The example configuration must be a file under 1 MB.');
    text = await file.readFile('utf8');
  } finally {
    await file.close();
  }
  var credentials = parseClient(text, client);
  var store = storeModule.createStore({
    directory: path.join(__dirname, '..', 'data', 'translation-credentials'),
    key: process.env.ADAPT_TRANSLATION_CONFIG_KEY
  });
  await store.save(tenant, client, credentials, { createOnly: true });
}

if (require.main === module) {
  run(process.argv.slice(2)).then(function() {
    process.stdout.write('Translation client credentials imported.\n');
  }, function(error) {
    var message = error.code === 'EEXIST' ? 'The translation client already exists; no credentials were replaced.' :
      error.code ? 'Could not read the example file or write the encrypted configuration.' : error.message;
    process.stderr.write(message + '\n');
    process.exitCode = 1;
  });
}

module.exports = { parseClient: parseClient };
