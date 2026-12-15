// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
const _ = require('underscore');
const async = require('async');
const crypto = require('crypto');
const fs = require('fs-extra');
const path = require('path');

const PICKER = 'adapt-contrib-languagePicker';
const CONFIG_DIFFERENCES = [
  '_id', '_courseId', '_tenantId', '__v', '_defaultLanguage', '_defaultDirection',
  '_enabledComponents', '_enabledExtensions', '_languagePicker'
];

function invalid(message) {
  const error = new Error(message);
  error.statusCode = 422;
  return error;
}

function language(value) {
  if (typeof value !== 'string' || !/^[a-z0-9-]+$/i.test(value)) {
    throw invalid('A selected course has an invalid language code.');
  }
  try {
    const canonical = Intl.getCanonicalLocales(value)[0];
    if (!canonical) throw invalid('A selected course has an invalid language code.');
    return canonical;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw invalid('A selected course has an invalid language code.');
  }
}

function plugins(configs, property) {
  const byName = new Map();
  configs.forEach(config => {
    const entries = config[property];
    if (entries === undefined || entries === null) return;
    if (typeof entries !== 'object') throw invalid('A selected course has invalid plugin settings.');
    Object.values(entries).forEach(entry => {
      if (!entry || typeof entry.name !== 'string' || !entry.name) {
        throw invalid('A selected course has invalid plugin settings.');
      }
      if (byName.has(entry.name) && !_.isEqual(byName.get(entry.name), entry)) {
        throw invalid('The selected courses have incompatible plugin settings. Export them separately.');
      }
      byName.set(entry.name, entry);
    });
  });
  return Array.from(byName.values());
}

/**
 * Prepare independently retrieved course JSON for a combined framework build.
 * The caller must authorise every course and validate its translation relationship.
 */
function prepare(versions) {
  if (!Array.isArray(versions) || versions.length < 2) {
    throw invalid('Select at least two languages for a combined package.');
  }
  const seenIds = new Set(), seenLanguages = new Set();
  const copies = versions.map(version => {
    if (!version || typeof version.id !== 'string' || !/^[a-f0-9]{24}$/i.test(version.id) ||
        !version.json || !Array.isArray(version.json.course) || version.json.course.length !== 1 ||
        !Array.isArray(version.json.config) || version.json.config.length !== 1 ||
        !version.json.course[0] || !version.json.config[0] ||
        String(version.json.course[0]._id) !== version.id) {
      throw invalid('A selected course could not be verified.');
    }
    if (seenIds.has(version.id.toLowerCase())) throw invalid('A course was selected more than once.');
    seenIds.add(version.id.toLowerCase());
    const config = version.json.config[0];
    const code = language(config._defaultLanguage);
    if (seenLanguages.has(code.toLowerCase())) {
      throw invalid('The selected courses use the same language code. Export them separately.');
    }
    seenLanguages.add(code.toLowerCase());
    if (!['ltr', 'rtl'].includes(config._defaultDirection) ||
        language(version.language) !== code || version.direction !== config._defaultDirection) {
      throw invalid('A selected course language or direction has changed. Refresh the selection.');
    }
    return { id: version.id, json: JSON.parse(JSON.stringify(version.json)) };
  });

  const base = copies[0].json;
  const configs = copies.map(copy => copy.json.config[0]);
  if (JSON.stringify(_.omit(base.config[0], CONFIG_DIFFERENCES)).includes('course/assets/')) {
    throw invalid('The shared configuration contains course assets that cannot be localised safely. Export the courses separately.');
  }
  copies.slice(1).forEach(copy => {
    if (!_.isEqual(_.omit(base.config[0], CONFIG_DIFFERENCES), _.omit(copy.json.config[0], CONFIG_DIFFERENCES)) ||
        !_.isEqual(base.course[0].themeVariables, copy.json.course[0].themeVariables) ||
        !_.isEqual(base.course[0].customStyle, copy.json.course[0].customStyle) ||
        !_.isEqual(base.course[0].menuSettings, copy.json.course[0].menuSettings)) {
      throw invalid('The selected courses have incompatible configuration, theme or menu settings. Export them separately.');
    }
  });

  const config = base.config[0];
  config._enabledComponents = plugins(configs, '_enabledComponents');
  config._enabledExtensions = plugins(configs, '_enabledExtensions');
  if (!config._enabledExtensions.some(entry => entry.name === PICKER)) {
    config._enabledExtensions.push({ name: PICKER });
  }
  config._languagePicker = {
    _isEnabled: true,
    title: 'Language selection',
    displayTitle: 'Please select a language',
    body: 'Select a language for this course.',
    _showOnCourseLoad: true,
    _languagePickerIconClass: 'icon-language-2',
    _restoreStateOnLanguageChange: false,
    _languages: configs.map(item => ({
      _language: item._defaultLanguage,
      _direction: item._defaultDirection,
      displayName: item._defaultLanguage,
      warningTitle: 'Change language?',
      warningMessage: 'Changing the language will reset your course progress. Do you want to continue?',
      _buttons: { yes: 'Yes', no: 'No' }
    }))
  };
  if (config._spoor && config._spoor._isEnabled !== false) {
    if (typeof config._spoor !== 'object' ||
        (config._spoor._reporting && typeof config._spoor._reporting !== 'object')) {
      throw invalid('The selected courses have invalid tracking settings.');
    }
    if (!config._spoor._reporting) config._spoor._reporting = {};
    config._spoor._reporting._resetStatusOnLanguageChange = true;
  }
  return copies;
}

function writeCourseJSON(outputPlugin, versions, destination, next) {
  try {
    if (!Array.isArray(versions) || versions.length < 2) {
      throw invalid('Select at least two languages for a combined package.');
    }
    const seen = new Set();
    versions.forEach(version => {
      if (!version || !version.json || !version.json.config) {
        throw invalid('A selected course could not be verified.');
      }
      const code = language(version.json.config._defaultLanguage).toLowerCase();
      if (seen.has(code)) throw invalid('The selected courses use the same language code. Export them separately.');
      seen.add(code);
    });
  } catch (error) {
    return next(error);
  }
  async.eachOfSeries(versions, (version, index, done) => {
    outputPlugin.writeCourseJSON(version.json, destination, done, { skipConfig: index !== 0 });
  }, next);
}

async function assetFiles(destination, version) {
  const folder = path.join(destination, version.json.config._defaultLanguage, 'assets');
  const entries = await fs.readdir(folder, { withFileTypes: true });
  return entries.map(entry => {
    if (!entry.isFile()) throw new Error('Unsupported asset in ' + folder + ': ' + entry.name);
    return { name: entry.name, file: path.join(folder, entry.name), version };
  });
}

function assetHash(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function shareEnglishAssets(versions, destination) {
  const english = versions.find(version => version.json.config._defaultLanguage.toLowerCase() === 'en');
  if (!english) return;
  const files = [];
  for (const version of versions) files.push(...await assetFiles(destination, version));
  const englishByHash = new Map();
  const englishSizes = new Set();
  for (const file of files.filter(item => item.version === english).sort((a, b) => a.name.localeCompare(b.name))) {
    const size = (await fs.stat(file.file)).size;
    englishSizes.add(size);
    const hash = size + ':' + await assetHash(file.file);
    if (!englishByHash.has(hash)) englishByHash.set(hash, []);
    englishByHash.get(hash).push(file);
  }
  const candidates = [];
  for (const file of files.filter(item => item.version !== english)) {
    const size = (await fs.stat(file.file)).size;
    if (!englishSizes.has(size)) continue;
    const matches = (englishByHash.get(size + ':' + await assetHash(file.file)) || [])
      .filter(item => path.extname(item.name).toLowerCase() === path.extname(file.name).toLowerCase());
    if (!matches.length) continue;
    const target = matches.find(item => item.name === file.name) || matches[0];
    const code = file.version.json.config._defaultLanguage;
    const englishCode = english.json.config._defaultLanguage;
    const from = 'course/' + code + '/assets/' + encodeURIComponent(file.name);
    const to = 'course/' + englishCode + '/assets/' + encodeURIComponent(target.name);
    const encoded = encodeURIComponent(file.name);
    candidates.push({ file, from, to, needles: [file.name, encoded, encoded.replace(/%[0-9A-F]{2}/g, part => part.toLowerCase())]
      .map(needle => Buffer.from(needle)) });
  }
  if (!candidates.length) return;

  // Keep assets that another asset may reference by a relative filename.
  const maxNeedle = candidates.reduce((max, candidate) =>
    candidate.needles.reduce((size, needle) => Math.max(size, needle.length), max), 0);
  for (const file of files) {
    let tail = Buffer.alloc(0);
    for await (const chunk of fs.createReadStream(file.file)) {
      const data = Buffer.concat([tail, chunk]);
      candidates.forEach(candidate => {
        if (!candidate.referenced && candidate.needles.some(needle => data.includes(needle))) {
          candidate.referenced = true;
        }
      });
      tail = data.slice(Math.max(0, data.length - maxNeedle + 1));
    }
  }

  for (const candidate of candidates) {
    if (candidate.referenced) continue;
    const escaped = candidate.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    candidate.longerNames = files.filter(file => file.version === candidate.file.version && file !== candidate.file)
      .map(file => encodeURIComponent(file.name)).filter(name => name.startsWith(encodeURIComponent(candidate.file.name)))
      .map(name => name.slice(encodeURIComponent(candidate.file.name).length));
    const longer = candidate.longerNames.length ?
      '(?!' + candidate.longerNames.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')' : '';
    const expression = new RegExp('(^|[^a-zA-Z0-9._~%+\\-/])' + escaped + longer + '(?![a-zA-Z0-9._~%+\\-/])', 'g');
    for (const version of versions) {
      const json = JSON.stringify(version.json);
      version.json = JSON.parse(json.replace(expression, (match, prefix) => prefix + candidate.to));
    }
  }

  for (const candidate of candidates) {
    if (candidate.referenced) continue;
    let remaining = JSON.stringify(versions).toLowerCase().split(candidate.to.toLowerCase()).join('');
    candidate.longerNames.forEach(suffix => {
      const longerPath = (candidate.from + suffix).toLowerCase();
      remaining = remaining.split(longerPath).join('');
    });
    const rawName = JSON.stringify(candidate.file.name).slice(1, -1).toLowerCase();
    if (remaining.includes(rawName) || remaining.includes(encodeURIComponent(candidate.file.name).toLowerCase())) continue;
    await fs.unlink(candidate.file.file);
    const manifest = path.join(destination, candidate.file.version.json.config._defaultLanguage, 'assets.json');
    const metadata = await fs.readJson(manifest);
    delete metadata[candidate.file.name];
    await fs.writeJson(manifest, metadata, { spaces: 2 });
  }
}

module.exports = { prepare, writeCourseJSON, shareEnglishAssets };
