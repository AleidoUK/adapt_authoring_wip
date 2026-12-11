var crypto = require('crypto');
var fs = require('fs').promises;
var constants = require('fs').constants;
var path = require('path');
var glossary = require('./translationGlossary');

function identifier(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value)) {
    throw new Error('Invalid translation tenant or client identifier.');
  }
  return value;
}

function encryptionKey(value) {
  if (typeof value !== 'string' || !/^[a-fA-F0-9]{64}$/.test(value)) {
    throw new Error('ADAPT_TRANSLATION_CONFIG_KEY must be a 32-byte hexadecimal key.');
  }
  return Buffer.from(value, 'hex');
}

function validate(credentials) {
  if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials) ||
      Object.keys(credentials).some(function(key) { return !['key', 'endpoint', 'region'].includes(key); }) ||
      typeof credentials.key !== 'string' || !credentials.key.trim() || credentials.key.length > 512 ||
      /[\r\n]/.test(credentials.key) || typeof credentials.region !== 'string' ||
      !/^[a-zA-Z0-9-]{1,64}$/.test(credentials.region) || typeof credentials.endpoint !== 'string') {
    throw new Error('A valid Azure Translator key, endpoint and region are required.');
  }
  var url;
  try { url = new URL(credentials.endpoint); }
  catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new Error('The Azure Translator endpoint is invalid.');
  }
  var host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash ||
      !['', '/'].includes(url.pathname) ||
      !(host === 'api.cognitive.microsofttranslator.com' ||
        /^api-[a-z0-9-]+\.cognitive\.microsofttranslator\.com$/.test(host) ||
        /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cognitiveservices\.azure\.com$/.test(host))) {
    throw new Error('The Azure Translator endpoint must be an approved HTTPS Azure endpoint.');
  }
  return { key: credentials.key, endpoint: url.origin, region: credentials.region };
}

async function privateDirectory(directory) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  var stats = await fs.lstat(directory);
  if (!stats.isDirectory() || stats.isSymbolicLink() || (stats.mode & 0o077) !== 0 ||
      typeof process.getuid === 'function' && stats.uid !== process.getuid()) {
    throw new Error('The translation credential directory must be private and owned by the server user.');
  }
}

function createStore(options) {
  if (!options || typeof options.directory !== 'string' || !path.isAbsolute(options.directory)) {
    throw new Error('An absolute translation credential directory is required.');
  }
  var root = options.directory;
  var key = encryptionKey(options.key);

  async function directory(tenant) {
    await privateDirectory(root);
    var child = path.join(root, identifier(tenant));
    await privateDirectory(child);
    return child;
  }

  async function write(dir, name, identity, config, saveOptions) {
      var iv = crypto.randomBytes(12);
      var cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(identity, 'utf8'));
      var ciphertext = Buffer.concat([cipher.update(JSON.stringify(config), 'utf8'), cipher.final()]);
      var payload = JSON.stringify({ version: 1, iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') });
      var target = path.join(dir, name + '.json');
      var temporary = path.join(dir, '.' + crypto.randomBytes(16).toString('hex') + '.tmp');
      var file;
      try {
        file = await fs.open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        await file.writeFile(payload, 'utf8');
        await file.sync();
        await file.close();
        file = null;
        if (saveOptions && saveOptions.createOnly) {
          await fs.link(temporary, target);
          await fs.unlink(temporary);
        } else {
          await fs.rename(temporary, target);
        }
      } catch (error) {
        if (file) await file.close();
        try { await fs.unlink(temporary); }
        catch (cleanupError) {
          if (cleanupError.code !== 'ENOENT') {
            throw new Error('Could not save credentials or remove the temporary encrypted file.');
          }
        }
        throw error;
      }
  }

  async function read(dir, name, identity) {
      var file = await fs.open(path.join(dir, name + '.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
      var text;
      try {
        var stats = await file.stat();
        if (!stats.isFile() || (stats.mode & 0o077) !== 0 ||
            typeof process.getuid === 'function' && stats.uid !== process.getuid() || stats.size > 16384) {
          throw new Error('The translation credential file is not private or has an invalid size.');
        }
        text = await file.readFile('utf8');
      } finally {
        await file.close();
      }
      var config;
      try {
        var payload = JSON.parse(text);
        if (payload.version !== 1 || typeof payload.iv !== 'string' ||
            typeof payload.tag !== 'string' || typeof payload.ciphertext !== 'string') throw new Error('Invalid record.');
        var iv = Buffer.from(payload.iv, 'base64'), tag = Buffer.from(payload.tag, 'base64');
        if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid encryption parameters.');
        var decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAAD(Buffer.from(identity, 'utf8'));
        decipher.setAuthTag(tag);
        config = JSON.parse(Buffer.concat([decipher.update(Buffer.from(payload.ciphertext, 'base64')), decipher.final()]).toString('utf8'));
      } catch (error) {
        throw new Error('The translation credential file could not be authenticated or decrypted.');
      }
      return config;
  }

  async function glossaryDirectory(tenant, client) {
    var dir = await directory(identifier(tenant));
    var parent = path.join(dir, 'glossaries');
    await privateDirectory(parent);
    var child = path.join(parent, identifier(client));
    await privateDirectory(child);
    return child;
  }

  async function names(dir) {
    var entries = await fs.readdir(dir, { withFileTypes: true });
    return entries.filter(function(entry) {
      return entry.isFile() && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.json$/.test(entry.name);
    }).map(function(entry) { return entry.name.slice(0, -5); }).sort();
  }

  return {
    save: async function(tenant, client, credentials, saveOptions) {
      identifier(tenant); identifier(client);
      return write(await directory(tenant), client, tenant + '\0' + client, validate(credentials), saveOptions);
    },

    load: async function(tenant, client) {
      identifier(tenant); identifier(client);
      return validate(await read(await directory(tenant), client, tenant + '\0' + client));
    },

    list: async function(tenant) {
      return names(await directory(identifier(tenant)));
    },

    saveGlossary: async function(tenant, client, name, config, saveOptions) {
      identifier(tenant); identifier(client); identifier(name);
      await this.load(tenant, client);
      return write(await glossaryDirectory(tenant, client), name,
        tenant + '\0' + client + '\0glossary\0' + name, glossary.validateConfig(config), saveOptions);
    },

    loadGlossary: async function(tenant, client, name) {
      identifier(tenant); identifier(client); identifier(name);
      return glossary.validateConfig(await read(await glossaryDirectory(tenant, client), name,
        tenant + '\0' + client + '\0glossary\0' + name));
    },

    listGlossaries: async function(tenant, client) {
      await this.load(tenant, client);
      var self = this, list = await names(await glossaryDirectory(tenant, client));
      return Promise.all(list.map(async function(name) {
        var config = await self.loadGlossary(tenant, client, name);
        return { name: name, sourceLanguage: config.sourceLanguage, targetLanguage: config.targetLanguage };
      }));
    }
  };
}

module.exports = { createStore: createStore, validate: validate };
