var assert = require('assert');
var targets = require('../lib/fullCourseTranslationTargets');

var SOURCE = 'a'.repeat(24), COPY = 'b'.repeat(24), COMPONENT = 'c'.repeat(24), TARGET = 'd'.repeat(24);

function harness() {
  var h = { queries: [], records: {
    course: [{ _id: COPY, _tenantId: 'tenant', title: '<p>Bonjour</p>' }],
    component: [{ _id: TARGET, _courseId: COPY, properties: { body: 'Texte' }, items: [{ body: 'Premier' }] }]
  } };
  h.copy = { _id: COPY, _tenantId: 'tenant', _translation: { sourceCourseId: SOURCE, idMap: [
    { type: 'course', sourceId: SOURCE, copiedId: COPY },
    { type: 'component', sourceId: COMPONENT, copiedId: TARGET }
  ] } };
  h.db = { retrieve: function(type, query, options, callback) {
    h.queries.push({ type: type, query: query });
    if (h.error) return callback(new Error('Read failed'));
    callback(null, (h.records[type] || []).filter(function(record) {
      return Object.keys(query).every(function(key) { return String(record[key]) === String(query[key]); });
    }));
  } };
  return h;
}

function change(type, id, path, details) {
  return Object.assign({ type: 'changed', current: { recordType: type, recordId: id, path: path } }, details);
}

describe('saved translation field comparison', function() {
  it('uses the saved mapping and copy-scoped records to display current translated fields', async function() {
    var h = harness();
    var result = await targets.attach(h.db, h.copy, [
      change('course', SOURCE, ['title']),
      change('component', COMPONENT, ['properties', 'body']),
      change('component', COMPONENT, ['properties', 'body'])
    ]);
    assert.deepStrictEqual(result.map(function(item) { return item.translation; }), [
      { status: 'available', value: '<p>Bonjour</p>', editorTarget: { type: 'settings' } },
      { status: 'available', value: 'Texte', editorTarget: { type: 'component', id: TARGET } },
      { status: 'available', value: 'Texte', editorTarget: { type: 'component', id: TARGET } }
    ]);
    assert.strictEqual(h.queries.length, 2);
    assert.deepStrictEqual(h.queries[0].query, { _id: COPY, _tenantId: 'tenant' });
    assert.deepStrictEqual(h.queries[1].query, { _id: TARGET, _courseId: COPY });
  });

  it('does not guess correspondences for array, moved, added or removed fields', async function() {
    var h = harness();
    var result = await targets.attach(h.db, h.copy, [
      change('component', COMPONENT, ['items', 0, 'body']),
      change('component', COMPONENT, ['items', '0', 'body']),
      change('component', COMPONENT, ['properties', 'body'], { moved: true }),
      change('component', COMPONENT, ['properties', 'body'], { type: 'added' }),
      change('component', COMPONENT, ['properties', 'body'], { type: 'removed' }),
      change('component', COMPONENT, ['properties', '__proto__'])
    ]);
    assert(result.every(function(item) { return item.translation.status === 'manual'; }));
    assert.strictEqual(h.queries.length, 0);
  });

  it('reports absent mappings and deleted or altered translated fields without guessing', async function() {
    var h = harness(), missingSource = 'e'.repeat(24);
    var result = await targets.attach(h.db, h.copy, [
      change('component', missingSource, ['body']),
      change('component', COMPONENT, ['properties', 'missing']),
      change('component', COMPONENT, ['items', 'body'])
    ]);
    assert.deepStrictEqual(result.map(function(item) { return item.translation.status; }), ['unmapped', 'missing', 'manual']);
    h.records.component[0]._courseId = 'f'.repeat(24);
    result = await targets.attach(h.db, h.copy, [change('component', COMPONENT, ['properties', 'body'])]);
    assert.strictEqual(result[0].translation.status, 'missing');
    delete h.copy._translation.idMap;
    result = await targets.attach(h.db, h.copy, [change('component', COMPONENT, ['properties', 'body'])]);
    assert.strictEqual(result[0].translation.status, 'unmapped');
  });

  it('only links to editor screens that can be identified safely', async function() {
    var h = harness(), PAGE = 'e'.repeat(24), TARGET_PAGE = 'f'.repeat(24);
    h.copy._translation.idMap.push({ type: 'contentobject', sourceId: PAGE, copiedId: TARGET_PAGE });
    h.records.contentobject = [{ _id: TARGET_PAGE, _courseId: COPY, _type: 'page', body: 'Page' }];
    h.records.course[0]._extensions = { _help: { body: 'Aide' } };
    var changes = [change('contentobject', PAGE, ['body']), change('course', SOURCE, ['_extensions', '_help', 'body'])];
    var result = await targets.attach(h.db, h.copy, changes);
    assert.deepStrictEqual(result[0].translation.editorTarget, { type: 'page', id: TARGET_PAGE });
    assert.strictEqual(result[1].translation.editorTarget, null);
    h.records.contentobject[0]._type = 'unexpected';
    result = await targets.attach(h.db, h.copy, changes);
    assert.strictEqual(result[0].translation.editorTarget, null);
  });

  it('rejects invalid mappings and database failures instead of returning unrelated content', async function() {
    var h = harness();
    h.copy._translation.idMap[1].sourceId = SOURCE;
    await assert.rejects(targets.attach(h.db, h.copy, [change('course', SOURCE, ['title'])]), /mapping is invalid/);
    h = harness(); h.copy._translation.idMap[1].copiedId = COPY;
    await assert.rejects(targets.attach(h.db, h.copy, [change('course', SOURCE, ['title'])]), /mapping is invalid/);
    h = harness(); h.copy._translation.idMap = 'invalid';
    await assert.rejects(targets.attach(h.db, h.copy, [change('course', SOURCE, ['title'])]), /mapping is invalid/);
    h = harness(); h.error = true;
    await assert.rejects(targets.attach(h.db, h.copy, [change('course', SOURCE, ['title'])]), /Read failed/);
  });
});
