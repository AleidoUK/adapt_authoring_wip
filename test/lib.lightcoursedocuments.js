var assert = require('assert');
var should = require('should');
var unzipper = require('unzipper');

var documentGenerator = require('../lib/lightcourse/documentGenerator');
var wordDocument = require('../lib/lightcourse/wordDocument');

function stubDb(componentTypesByName) {
  return {
    retrieve: function (collection, search, options, callback) {
      if ('function' === typeof options) {
        callback = options;
      }
      var match = componentTypesByName[search.component];
      callback(null, match ? [match] : []);
    }
  };
}

function sampleData(overrides) {
  return Object.assign({
    title: 'My Course',
    versionNumber: '1.0',
    isDraft: false,
    headerData: { reviewingInstructions: 'Please check tone and clarity.' },
    contentTree: { children: [
      { _id: 'page-1', type: 'page', children: [
        { _id: 'article-1', type: 'article', children: [
          { _id: 'block-1', type: 'block', children: [
            { _id: 'comp-1', type: 'component', _component: 'text', title: 'Welcome', body: '<p>Hello <strong>world</strong>.</p>' }
          ]}
        ]}
      ]}
    ]},
    glossaryItems: [{ _id: 'g1', term: 'Adapt', description: 'A framework.' }],
    resourceItems: [{ _id: 'r1', title: 'Community Site', description: 'Visit us.' }],
    helpContent: { popup: { title: 'Need help?', body: 'Click here.', instruction: '' }, items: [{ _id: 'h1', title: 'Item one', body: 'Item body text' }] }
  }, overrides || {});
}

describe('generateMarkdown', function() {
  it('preserves submenu hierarchy in headings and component IDs', function(done) {
    var data = sampleData();
    data.contentTree.children = [{ _id: 'submenu', type: 'submenu', title: 'Menu', children: data.contentTree.children }];
    documentGenerator.generateMarkdown(data, stubDb({}), function(error, markdown) {
      should.not.exist(error);
      markdown.should.match(/<!-- lcid:submenu -->\n# Submenu 1/);
      markdown.should.match(/<!-- lcid:page-1 -->\n## Page 1\.1/);
      markdown.should.match(/<!-- lcid:comp-1 -->\n##### text: Welcome/);
      var parsed = documentGenerator.parseMarkdown(markdown);
      parsed.errors.should.eql([]);
      done();
    });
  });

  it('should embed an invisible lcid HTML comment directly above every content-tree/glossary/resource/help heading', function(done) {
    documentGenerator.generateMarkdown(sampleData(), stubDb({}), function(error, markdown) {
      should.not.exist(error);
      markdown.should.match(/<!-- lcid:page-1 -->\n# Page 1/);
      markdown.should.match(/<!-- lcid:article-1 -->\n## Article 1\.1/);
      markdown.should.match(/<!-- lcid:block-1 -->\n### Block 1\.1\.1/);
      markdown.should.match(/<!-- lcid:comp-1 -->\n#### text: Welcome/);
      markdown.should.match(/<!-- lcid:g1 -->\n##### Adapt/);
      markdown.should.match(/<!-- lcid:r1 -->\n##### Community Site/);
      markdown.should.match(/<!-- lcid:h1 -->\n##### Item one/);
      done();
    });
  });

  it('should include the component\'s translatable field values as body text, resolved against its real schema', function(done) {
    documentGenerator.generateMarkdown(sampleData(), stubDb({}), function(error, markdown) {
      should.not.exist(error);
      markdown.should.containEql('<p>Hello <strong>world</strong>.</p>');
      done();
    });
  });

  it('omits extension fields from Markdown and Word exports', async function() {
    var data = sampleData(), component = data.contentTree.children[0].children[0].children[0].children[0];
    component._extensions = { _menuButton: { navLabel: 'Extension navigation label' } };
    var text = { type: 'string', translatable: true };
    var schema = { displayName: 'Text', properties: {
      title: text, body: text,
      _extensions: { type: 'object', properties: {
        _menuButton: { type: 'object', properties: { navLabel: text } }
      } }
    } };
    var db = stubDb({ text: schema });
    var markdown = await new Promise(function(resolve, reject) {
      documentGenerator.generateMarkdown(data, db, function(error, output) {
        if (error) reject(error); else resolve(output);
      });
    });
    markdown.should.containEql('Hello <strong>world</strong>.');
    markdown.should.not.containEql('Extension navigation label');
    var buffer = await new Promise(function(resolve, reject) {
      documentGenerator.generateDocx(data, db, function(error, output) {
        if (error) reject(error); else resolve(output);
      });
    });
    var zip = await unzipper.Open.buffer(buffer);
    var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
    assert(xml.includes('Hello'));
    assert(!xml.includes('Extension navigation label'));
  });

  it('should label the document as a draft when isDraft is true, per the main plan', function(done) {
    documentGenerator.generateMarkdown(sampleData({ isDraft: true }), stubDb({}), function(error, markdown) {
      should.not.exist(error);
      markdown.should.containEql('Draft (unpublished)');
      done();
    });
  });

  it('should omit the glossary/resources/help sections entirely when their lists are empty', function(done) {
    documentGenerator.generateMarkdown(sampleData({ glossaryItems: [], resourceItems: [], helpContent: null }), stubDb({}), function(error, markdown) {
      should.not.exist(error);
      markdown.should.not.containEql('## Glossary');
      markdown.should.not.containEql('## Resources');
      markdown.should.not.containEql('## Help');
      done();
    });
  });
});

describe('generateDocx', function() {
  it('should produce a non-empty docx buffer without error', function(done) {
    documentGenerator.generateDocx(sampleData(), stubDb({}), function(error, buffer) {
      should.not.exist(error);
      Buffer.isBuffer(buffer).should.be.true();
      buffer.length.should.be.above(0);
      done();
    });
  });

  it('starts each component on a new page and separates component items', async function() {
    var data = { title: 'My Course', storyboard: false, headerData: {}, tags: [] };
    var blocks = [
      { id: 'component-1', level: 4, heading: 'Text', headingLevel: 2, fields: [
        { path: '_items[0].title', text: 'First item' },
        { path: '_items[0].body', text: 'First item body' },
        { path: '_items[1].title', text: 'Second item' },
        { path: '_items[1].body', text: 'Second item body' }
      ] },
      { id: 'component-2', level: 4, heading: 'Text', headingLevel: 2, fields: [
        { path: 'title', text: 'Another component' }
      ] }
    ];
    var buffer = await new Promise(function(resolve, reject) {
      wordDocument.generate(data, blocks, function(error, output) {
        if (error) reject(error); else resolve(output);
      });
    });
    var zip = await unzipper.Open.buffer(buffer);
    var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
    assert.strictEqual((xml.match(/<w:pageBreakBefore(?:\s[^>]*)?\/>/g) || []).length, 3);
    var paragraphs = xml.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g);
    var separators = paragraphs.filter(function(paragraph) {
      return paragraph.includes('<w:pBdr>') && paragraph.includes('<w:bottom') &&
        !paragraph.includes('<w:top') && !paragraph.includes('<w:left') && !paragraph.includes('<w:right');
    });
    assert.strictEqual(separators.length, 2);
  });

  it('places a separator above an image-only item in the Word export', async function() {
    var data = { title: 'My Course', storyboard: true, imageAssets: [{
      _id: '1234567890abcdef12345678', filename: 'image.svg', mimeType: 'image/svg+xml'
    }] };
    var buffer = await new Promise(function(resolve, reject) {
      wordDocument.generate(data, [{
        id: 'component-1', level: 4, heading: 'Graphic', fields: [],
        images: [{ path: '_items[0]._graphic.src', src: '1234567890abcdef12345678' }]
      }], function(error, output) {
        if (error) reject(error); else resolve(output);
      });
    });
    var zip = await unzipper.Open.buffer(buffer);
    var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
    var paragraphs = xml.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g);
    assert(paragraphs.some(function(paragraph) {
      return paragraph.includes('<w:pBdr>') && paragraph.includes('<w:bottom') &&
        !paragraph.includes('<w:top') && !paragraph.includes('<w:left') && !paragraph.includes('<w:right');
    }));
    assert(xml.includes('Image unavailable: Word image previews support PNG, JPEG, GIF and BMP files.'));
  });
});

describe('generateAudioScriptDocx', function() {
  it('spaces headings and pairs item titles and transcripts with preview-style separators', async function() {
    var data = sampleData();
    var page = data.contentTree.children[0];
    page.title = 'Topic title';
    var component = page.children[0].children[0].children[0];
    component.uniqueId = 'COMP-123';
    component._items = [
      { title: 'First item', displayTitle: 'Visible first item', body: 'Private item body' },
      { title: 'Second item' },
      { title: 'Title without transcript' },
      { title: '' }
    ];
    component._extensions = { _audio: {
      transcript: '<p>Component transcript</p><p>Another transcript paragraph</p>',
      _componentItems: { _items: [
        { transcript: '<p>First transcript</p>' },
        { transcript: '<p>Second transcript</p>' },
        {},
        { transcript: 'Untitled transcript' },
        { transcript: 'Orphan transcript' }
      ] }
    } };
    var buffer = await new Promise(function(resolve, reject) {
      documentGenerator.generateAudioScriptDocx(data, stubDb({}), function(error, output) {
        if (error) reject(error); else resolve(output);
      });
    });
    var zip = await unzipper.Open.buffer(buffer);
    var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
    var paragraphs = xml.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g);
    function paragraph(text) {
      return paragraphs.find(function(value) { return value.includes('>' + text + '<'); });
    }
    var expected = ['My Course', 'Topic title', 'Welcome', 'Unique ID: COMP-123', 'Component transcript',
      'Another transcript paragraph',
      'Visible first item', 'First transcript', 'Second item', 'Second transcript',
      'Title without transcript', 'Untitled transcript', 'Orphan transcript'];
    var positions = expected.map(function(text) {
      var index = paragraphs.indexOf(paragraph(text));
      assert(index !== -1, 'Missing ' + text);
      return index;
    });
    positions.forEach(function(index, i) { if (i) assert(index > positions[i - 1]); });
    assert(!xml.includes('Private item body'));
    assert(!xml.includes('>First item<'));
    assert(paragraph('Topic title').includes('<w:spacing'));
    assert(paragraph('Welcome').includes('w:before="400"'));
    assert(paragraph('Visible first item').includes('w:val="Heading4"'));
    assert(paragraph('13 words'));
    assert(xml.includes('>Total word count: 13<'));
    assert(xml.includes('WORD COUNT BREAKDOWN BY TOPIC'));
    assert(xml.includes('>TOTAL</w:t>'));
    var boxes = xml.match(/<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>/g) || [];
    assert.strictEqual(boxes.length, 6);
    var summaryRows = boxes[boxes.length - 1].match(/<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g);
    function rowValues(row) {
      return (row.match(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g) || []).map(function(cell) {
        return (cell.match(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/) || [null, ''])[1];
      });
    }
    assert.deepStrictEqual(summaryRows.map(rowValues), [
      ['Title', 'Screens', 'Wordcount', 'Duration', 'Comments'],
      ['Course and menu', '', '0', '', ''],
      ['Topic title', '1', '13', '1 min', ''],
      ['Resources', '', '0', '', ''],
      ['Glossary', '', '0', '', ''],
      ['TOTAL', '1', '13', '1 min', '']
    ]);
    ['Component transcript', 'First transcript', 'Second transcript', 'Untitled transcript', 'Orphan transcript']
      .forEach(function(text) {
        var box = boxes.find(function(value) { return value.includes('>' + text + '<'); });
        assert(box, 'Missing transcript box for ' + text);
        assert(box.includes('<w:tcBorders>'));
        assert(box.includes('<w:tcMar>'));
        assert(!box.includes('w:val="Heading4"'));
      });
    assert(boxes[0].includes('Another transcript paragraph'));
    assert(!boxes.some(function(box) { return box.includes('Title without transcript'); }));
    var separators = paragraphs.filter(function(value) { return value.includes('<w:pBdr>') && value.includes('<w:bottom'); });
    assert.strictEqual(separators.length, 5);
    assert(paragraphs[positions[6] - 1].includes('<w:pBdr>'));
    assert(paragraphs[positions[8] - 1].includes('<w:pBdr>'));
  });

  it('includes titled items without audio and retains page titles under a submenu', async function() {
    var data = sampleData();
    var page = data.contentTree.children[0];
    page.title = 'Nested topic';
    page.children[0].children[0].children[0]._items = [{ title: 'Silent item' }, {}];
    data.contentTree.children = [{ type: 'submenu', title: 'Menu title', children: [page] }];
    var buffer = await new Promise(function(resolve, reject) {
      documentGenerator.generateAudioScriptDocx(data, stubDb({}), function(error, output) {
        if (error) reject(error); else resolve(output);
      });
    });
    var zip = await unzipper.Open.buffer(buffer);
    var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
    assert(xml.includes('Menu title'));
    assert(xml.includes('Nested topic'));
    assert(xml.includes('Silent item'));
    assert.strictEqual((xml.match(/<w:pBdr>/g) || []).length, 1);
    assert(xml.includes('<w:pageBreakBefore'));
  });
});

describe('topic breakdown', function() {
  it('uses page titles and counts half-width pairs only within the same block in both light course Word exports', async function() {
    var data = sampleData();
    data.pluginSelections = { extensions: ['resources', 'glossary'] };
    data.glossaryItems = [{ _id: 'g1', term: 'Adapt', description: Array(100).fill('glossary').join(' ') }];
    data.body = '<p>Course introduction text</p>';
    data.headerData.versionHistory = [{ version: '0.1', words: 1234 }];
    var page = data.contentTree.children[0];
    page.title = 'Module 1: Ownership';
    page.displayTitle = page.title;
    page.body = 'Page opening words';
    var block = page.children[0].children[0];
    function component(id, layout) {
      return { _id: id, type: 'component', _component: 'text', _layout: layout, title: 'One', body: 'Two' };
    }
    block.children = [component('left', 'left'), component('right', 'right')];
    block.children[0].body = Array(250).fill('word').join(' ');
    page.children[0].children.push(
      { _id: 'block-2', type: 'block', children: [component('left-alone', 'left')] },
      { _id: 'block-3', type: 'block', children: [component('right-alone', 'right')] },
      { _id: 'block-4', type: 'block', children: [component('full', 'full')] }
    );
    data.contentTree.children = [{ _id: 'menu', type: 'submenu', title: 'Menu',
      children: [page, { _id: 'page-2', type: 'page', title: 'Resources', children: [] }] }];
    var db = stubDb({ text: { properties: {
      title: { type: 'string', translatable: true }, body: { type: 'string', translatable: true }
    } } });
    for (var method of ['generateDocx', 'generateReadDocx']) {
      var buffer = await new Promise(function(resolve, reject) {
        documentGenerator[method](data, db, function(error, output) {
          if (error) reject(error); else resolve(output);
        });
      });
      var zip = await unzipper.Open.buffer(buffer);
      var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
      var heading = xml.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g).find(function(value) {
        return value.includes('WORD COUNT BREAKDOWN BY TOPIC');
      });
      assert(heading.includes('w:val="Heading2"'));
      assert(heading.includes('<w:pageBreakBefore'));
      var tables = xml.match(/<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>/g);
      var rows = tables[tables.length - 1].match(/<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g);
      function values(row) {
        return (row.match(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g) || []).map(function(cell) {
          return (cell.match(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/) || [null, ''])[1];
        });
      }
      assert.deepStrictEqual(rows.map(values), [
        ['Title', 'Screens', 'Wordcount', 'Duration', 'Comments'],
        ['Course and menu', '', '13', '', ''],
        ['Module 1: Ownership', '4', '259', '2 mins', ''],
        ['Resources', '0', '0', '0 mins', ''],
        ['Resources', '', '4', '', ''],
        ['Glossary', '', '101', '', ''],
        ['TOTAL', '4', '377', '3 mins', '']
      ]);
      assert.strictEqual((rows[6].match(/w:fill="E5E5E5"/g) || []).length, 5);
      assert.strictEqual((rows[6].match(/<w:b\/>/g) || []).length, 5);
      if (method === 'generateDocx') {
        assert(xml.includes('>1234</w:t>'));
        assert(xml.includes('>Total word count: 377<'));
      }
    }
    var counts = await new Promise(function(resolve, reject) {
      documentGenerator.countSummary(data, db, function(error, result) {
        if (error) reject(error); else resolve(result);
      });
    });
    assert.deepStrictEqual(counts, { total: 377, screens: 5 });
    data.pluginSelections.extensions = [];
    for (var method of ['generateDocx', 'generateReadDocx']) {
      var disabled = await new Promise(function(resolve, reject) {
        documentGenerator[method](data, db, function(error, output) {
          if (error) reject(error); else resolve(output);
        });
      });
      var disabledZip = await unzipper.Open.buffer(disabled);
      var disabledXml = (await disabledZip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
      var disabledTables = disabledXml.match(/<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>/g);
      var disabledRows = disabledTables[disabledTables.length - 1].match(/<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g);
      assert.deepStrictEqual(disabledRows.slice(-3).map(values), [
        ['Resources', '', '0', '', ''], ['Glossary', '', '0', '', ''], ['TOTAL', '4', '272', '2 mins', '']
      ]);
      if (method === 'generateDocx') assert(disabledXml.includes('>Total word count: 272<'));
    }
    counts = await new Promise(function(resolve, reject) {
      documentGenerator.countSummary(data, db, function(error, result) {
        if (error) reject(error); else resolve(result);
      });
    });
    assert.deepStrictEqual(counts, { total: 272, screens: 5 });
  });

  it('propagates component schema errors when calculating version-history counts', async function() {
    await assert.rejects(new Promise(function(resolve, reject) {
      documentGenerator.countSummary(sampleData(), { retrieve: function(type, query, options, callback) {
        callback(new Error('Schema unavailable'));
      } }, function(error, result) { if (error) reject(error); else resolve(result); });
    }), /Schema unavailable/);
  });
});

describe('parseDocx (document round-trip)', function() {
  it('should re-extract every embedded node ID and its structural level after a .docx round-trip', function(done) {
    documentGenerator.generateDocx(sampleData(), stubDb({}), function(error, buffer) {
      should.not.exist(error);
      documentGenerator.parseDocx(buffer, function(parseError, parsed) {
        should.not.exist(parseError);
        parsed.errors.should.eql([]);
        var ids = parsed.blocks.map(function(b) { return b.id; });
        ids.should.containDeep(['page-1', 'article-1', 'block-1', 'comp-1', 'g1', 'r1', 'h1']);
        parsed.blocks.find(function(b) { return b.id === 'page-1'; }).level.should.equal(1);
        parsed.blocks.find(function(b) { return b.id === 'comp-1'; }).level.should.equal(4);
        done();
      });
    });
  });

  it('should scope each block\'s body text correctly, not leaking into/from document-furniture headings (title, section dividers)', function(done) {
    documentGenerator.generateDocx(sampleData(), stubDb({}), function(error, buffer) {
      should.not.exist(error);
      documentGenerator.parseDocx(buffer, function(parseError, parsed) {
        should.not.exist(parseError);
        var component = parsed.blocks.find(function(b) { return b.id === 'comp-1'; });
        component.body.should.containEql('Welcome');
        component.body.should.containEql('Hello world.'); // HTML stripped for docx, per stripHtmlForDocx
        component.body.should.not.containEql('Adapt'); // must not have swallowed the glossary section

        var glossaryItem = parsed.blocks.find(function(b) { return b.id === 'g1'; });
        glossaryItem.body.should.equal('A framework.');
        done();
      });
    });
  });

  it('should reject (not guess) a heading with no lcid bookmark', function(done) {
    var docx = require('docx');
    var doc = new docx.Document({ sections: [{ children: [
      new docx.Paragraph({ heading: docx.HeadingLevel.TITLE, text: 'Course' }),
      new docx.Paragraph({ heading: docx.HeadingLevel.HEADING_1, text: 'Page 1 (no bookmark)' })
    ]}]});
    docx.Packer.toBuffer(doc).then(function(buffer) {
      documentGenerator.parseDocx(buffer, function(error, parsed) {
        should.not.exist(error);
        parsed.errors.length.should.equal(1);
        parsed.errors[0].should.match(/no lcid bookmark/);
        done();
      });
    });
  });

  it('should reject (not guess) a duplicated lcid bookmark', function(done) {
    var docx = require('docx');
    var doc = new docx.Document({ sections: [{ children: [
      new docx.Paragraph({ heading: docx.HeadingLevel.HEADING_1, children: [ new docx.Bookmark({ id: 'lcid_page-1', children: [new docx.TextRun('Page 1')] }) ] }),
      new docx.Paragraph({ heading: docx.HeadingLevel.HEADING_2, children: [ new docx.Bookmark({ id: 'lcid_page-1', children: [new docx.TextRun('Article 1.1')] }) ] })
    ]}]});
    docx.Packer.toBuffer(doc).then(function(buffer) {
      documentGenerator.parseDocx(buffer, function(error, parsed) {
        should.not.exist(error);
        parsed.errors.length.should.equal(1);
        parsed.errors[0].should.match(/duplicate lcid/);
        done();
      });
    });
  });

  it('should not flag the document title or the Glossary/Resources/Help section dividers as missing an lcid', function(done) {
    documentGenerator.generateDocx(sampleData(), stubDb({}), function(error, buffer) {
      should.not.exist(error);
      documentGenerator.parseDocx(buffer, function(parseError, parsed) {
        should.not.exist(parseError);
        parsed.errors.should.eql([]);
        done();
      });
    });
  });

  it('should report an unreadable/non-docx buffer as a structural error rather than throwing', function(done) {
    documentGenerator.parseDocx(Buffer.from('not a real docx file'), function(error, parsed) {
      should.not.exist(error);
      parsed.errors.length.should.be.above(0);
      parsed.blocks.should.eql([]);
      done();
    });
  });
});

describe('parseMarkdown (document round-trip)', function() {
  it('should re-extract every embedded node ID and its structural level after a markdown round-trip', function(done) {
    documentGenerator.generateMarkdown(sampleData(), stubDb({}), function(error, markdown) {
      should.not.exist(error);
      var parsed = documentGenerator.parseMarkdown(markdown);
      parsed.errors.should.eql([]);
      var ids = parsed.blocks.map(function(b) { return b.id; });
      ids.should.containDeep(['page-1', 'article-1', 'block-1', 'comp-1', 'g1', 'r1', 'h1']);
      parsed.blocks.find(function(b) { return b.id === 'page-1'; }).level.should.equal(1);
      parsed.blocks.find(function(b) { return b.id === 'comp-1'; }).level.should.equal(4);
      done();
    });
  });

  it('should scope each block\'s body text correctly, not leaking into/from document-furniture headings (title, section dividers)', function(done) {
    documentGenerator.generateMarkdown(sampleData(), stubDb({}), function(error, markdown) {
      should.not.exist(error);
      var parsed = documentGenerator.parseMarkdown(markdown);
      var component = parsed.blocks.find(function(b) { return b.id === 'comp-1'; });
      component.body.should.containEql('Welcome');
      component.body.should.containEql('<p>Hello <strong>world</strong>.</p>');
      component.body.should.not.containEql('Adapt'); // must not have swallowed the glossary section

      var glossaryItem = parsed.blocks.find(function(b) { return b.id === 'g1'; });
      glossaryItem.body.should.equal('A framework.');
      done();
    });
  });

  it('should reject (not guess) a heading with no preceding lcid comment', function() {
    var parsed = documentGenerator.parseMarkdown('# Title\n\n# Page 1\n\nSome text');
    parsed.errors.length.should.equal(1);
    parsed.errors[0].should.match(/no preceding lcid comment/);
  });

  it('should reject (not guess) a duplicated lcid comment', function() {
    var parsed = documentGenerator.parseMarkdown('# Title\n\n<!-- lcid:page-1 -->\n# Page 1\n\n<!-- lcid:page-1 -->\n## Article 1.1');
    parsed.errors.length.should.equal(1);
    parsed.errors[0].should.match(/duplicate lcid/);
  });

  it('should not flag the document title or the Glossary/Resources/Help section dividers as missing an lcid', function(done) {
    documentGenerator.generateMarkdown(sampleData(), stubDb({}), function(error, markdown) {
      should.not.exist(error);
      documentGenerator.parseMarkdown(markdown).errors.should.eql([]);
      done();
    });
  });
});
