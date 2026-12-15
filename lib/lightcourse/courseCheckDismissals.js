// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var crypto = require('crypto');

function indexFields(fields) {
  return fields.map(function(field, index) {
    return Object.assign({}, field, { _courseCheckSourceIndex: index });
  });
}

function identify(findings, fields) {
  var sources = fields.map(function(field) {
    return crypto.createHash('sha256').update(field.text).digest('hex');
  });
  var occurrences = new Map();
  return findings.map(function(finding) {
    var index = finding._courseCheckSourceIndex;
    if (!Number.isInteger(index) || index < 0 || index >= fields.length) {
      throw new Error('A course check finding has no matching content field.');
    }
    var identity = JSON.stringify([
      finding.nodeId || '', finding.nodeId ? '' : finding.location || '', finding.field || '',
      finding.category, finding.message, finding.excerpt || '', finding.suggestion || '', sources[index]
    ]);
    var occurrence = occurrences.get(identity) || 0;
    occurrences.set(identity, occurrence + 1);
    var id = crypto.createHash('sha256').update(identity + ':' + occurrence).digest('hex');
    var result = Object.assign({}, finding, { id: id });
    delete result._courseCheckSourceIndex;
    return result;
  });
}

function collection(db) {
  if (!db.conn || !db.conn.db) throw new Error('Course check dismissal database unavailable.');
  return db.conn.db.collection('course_check_dismissals');
}

function key(type, courseId, id) {
  return type + ':' + String(courseId) + ':' + id;
}

async function apply(db, type, courseId, findings, fields) {
  var identified = identify(findings, fields);
  if (!identified.length) return identified;
  var ids = identified.map(function(finding) { return key(type, courseId, finding.id); });
  var saved = await collection(db).find({ _id: { $in: ids } }, { projection: { _id: 1 } }).toArray();
  var dismissed = new Set(saved.map(function(item) { return item._id; }));
  return identified.map(function(finding) {
    return Object.assign(finding, { dismissed: dismissed.has(key(type, courseId, finding.id)) });
  });
}

async function set(db, type, courseId, id, dismissed) {
  if (!/^[a-f0-9]{64}$/.test(id) || typeof dismissed !== 'boolean') {
    throw Object.assign(new Error('Provide a valid finding and dismissal status.'), { statusCode: 400 });
  }
  var store = collection(db), query = { _id: key(type, courseId, id) };
  if (!dismissed) return store.deleteOne(query);
  return store.updateOne(query, { $setOnInsert: { createdAt: new Date() } }, { upsert: true });
}

module.exports = { indexFields: indexFields, identify: identify, apply: apply, set: set };
