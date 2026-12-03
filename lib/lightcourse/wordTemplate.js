var docx = require('docx');
var fs = require('fs');
var path = require('path');
var wordFields = require('./wordFields');
var wordcount = require('../lightcoursewordcount');

var COLORS = {
  navy: '1C3F66',
  ink: '0E1F33',
  lime: 'C8F169',
  darkGreen: '006B61',
  stone: '5E6B68',
  paper: 'F6F5F1',
  sage: 'DCE3DD'
};

var WORDS_PER_MINUTE = 125;

function dateStamp(date) {
  var value = date || new Date();
  var day = String(value.getDate()).padStart(2, '0');
  var month = String(value.getMonth() + 1).padStart(2, '0');
  return day + '/' + month + '/' + value.getFullYear();
}

function documentId(data) {
  if (data && data.documentId) return data.documentId;
  var id = data && data._lightCourseId;
  if (!id) return 'WG-0X';
  var value = String(id).replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return 'WG-' + (value.slice(-4) || '0X');
}

function documentVersion(data) {
  if (!data) return 'V1';
  if (data.isDraft) return 'Draft';
  return data.versionNumber ? 'V' + data.versionNumber : 'V1';
}

function footer(data) {
  var logoSvgPath = path.join(__dirname, '..', '..', 'walkgrove-logo-primary.svg');
  var logoPngPath = path.join(__dirname, '..', '..', 'frontend', 'src', 'core', 'assets', 'walkgrove-logo-primary.png');
  var logo = null;
  if (fs.existsSync(logoSvgPath) && fs.existsSync(logoPngPath)) {
    logo = new docx.ImageRun({
      type: 'svg',
      data: fs.readFileSync(logoSvgPath),
      fallback: {
        type: 'png',
        data: fs.readFileSync(logoPngPath),
        transformation: { width: 180, height: 56 }
      },
      transformation: { width: 180, height: 56 },
      altText: { title: 'Walkgrove', description: 'Walkgrove logo', name: 'Walkgrove logo' }
    });
  }
  var left = [
    new docx.TextRun({ text: 'Walkgrove Template', bold: false, font: 'Anuphan SemiBold', size: 16, color: COLORS.navy }),
    new docx.TextRun({ text: '\nPublishing date: ' + dateStamp(), font: 'Arial', size: 16, color: COLORS.ink })
  ];
  var middle = [
    new docx.TextRun({ text: 'Document ID:  ' + documentId(data), font: 'Arial', size: 16, color: COLORS.ink }),
    new docx.TextRun({ text: '\nSecurity class: Internal', font: 'Arial', size: 16, color: COLORS.ink })
  ];
  var right = [
    new docx.TextRun({ text: 'Document Version: ' + documentVersion(data), font: 'Arial', size: 16, color: COLORS.ink }),
    new docx.TextRun({ text: '\nPage ', font: 'Arial', size: 16, color: COLORS.ink }),
    new docx.TextRun({ children: [docx.PageNumber.CURRENT], font: 'Arial', size: 16, color: COLORS.ink }),
    new docx.TextRun({ text: ' / ', font: 'Arial', size: 16, color: COLORS.ink }),
    new docx.TextRun({ children: [docx.PageNumber.TOTAL_PAGES], font: 'Arial', size: 16, color: COLORS.ink })
  ];
  return new docx.Footer({
    children: [new docx.Table({
      width: { size: 100, type: docx.WidthType.PERCENTAGE },
      borders: {
        top: { style: docx.BorderStyle.SINGLE, size: 6, color: COLORS.navy },
        bottom: { style: docx.BorderStyle.NONE, size: 0, color: COLORS.paper },
        left: { style: docx.BorderStyle.NONE, size: 0, color: COLORS.paper },
        right: { style: docx.BorderStyle.NONE, size: 0, color: COLORS.paper },
        insideHorizontal: { style: docx.BorderStyle.NONE, size: 0, color: COLORS.paper },
        insideVertical: { style: docx.BorderStyle.NONE, size: 0, color: COLORS.paper }
      },
      rows: [new docx.TableRow({ children: [
        new docx.TableCell({ children: [new docx.Paragraph({ children: left })], width: { size: 30, type: docx.WidthType.PERCENTAGE } }),
        new docx.TableCell({ children: [new docx.Paragraph({ children: middle })], width: { size: 30, type: docx.WidthType.PERCENTAGE } }),
        new docx.TableCell({ children: [new docx.Paragraph({ alignment: docx.AlignmentType.RIGHT, children: right })],
          width: { size: 20, type: docx.WidthType.PERCENTAGE } }),
        new docx.TableCell({
          children: [new docx.Paragraph({
            alignment: docx.AlignmentType.RIGHT,
            children: logo ? [logo] : [new docx.TextRun({ text: 'WALKGROVE', bold: false, font: 'Anuphan SemiBold', size: 16, color: COLORS.navy })]
          })],
          width: { size: 20, type: docx.WidthType.PERCENTAGE }
        })
      ] })]
    })]
  });
}

function duration(wordCount) {
  if (!wordCount) return '0 mins';
  var minutes = Math.max(1, Math.round(wordCount / WORDS_PER_MINUTE));
  return minutes + (minutes === 1 ? ' min' : ' mins');
}

function countSummaryFields(fields) {
  var title = fields.find(function(field) { return field.path === 'title'; });
  var displayTitle = fields.find(function(field) { return field.path === 'displayTitle'; });
  var duplicateTitle = title && displayTitle &&
    wordFields.plainText(title.text).trim() === wordFields.plainText(displayTitle.text).trim();
  return fields.reduce(function(total, field) {
    return total + (duplicateTitle && field.path === 'displayTitle' ? 0 : wordcount.countWords(field.text));
  }, 0);
}

function summaryRows(blocks, data) {
  var rows = [];
  var current = null;
  var groups;
  var supplemental = { resources: 0, glossary: 0 };
  var courseWords = data.summaryCourseWords === undefined ? countSummaryFields(
    ['title', 'displayTitle', 'body'].map(function(path) { return { path: path, text: data[path] }; })
  ) : data.summaryCourseWords;

  function flush() {
    if (!current) return;
    Object.keys(groups).forEach(function(key) {
      current.screens += Math.max(groups[key].left, groups[key].right);
    });
    rows.push(current);
    current = null;
  }

  (blocks || []).forEach(function(block) {
    if (block.level === 1) {
      flush();
      if (['page', 'menu', 'submenu'].includes(block.summaryType)) {
        courseWords += block.summaryWordCount === undefined ?
          (block.fields || []).reduce(function(total, field) {
            return total + (['title', 'body', 'instruction'].includes(field.path) ? wordcount.countWords(field.text) : 0);
          }, 0) : block.summaryWordCount;
      }
      if (block.summaryType !== 'page') return;
      var title = wordFields.plainText(block.summaryTitle).trim();
      current = { title: title || block.heading || 'Untitled topic', screens: 0, words: 0 };
      groups = Object.create(null);
    } else if (block.level === 4 && current) {
      if ((block.layout === 'left' || block.layout === 'right') && block.screenGroup != null) {
        var key = String(block.screenGroup);
        if (!groups[key]) groups[key] = { left: 0, right: 0 };
        groups[key][block.layout]++;
      } else {
        current.screens++;
      }
      current.words += Number(block.wordCount) || 0;
    } else if (block.level === 5 && supplemental[block.summaryCategory] !== undefined) {
      supplemental[block.summaryCategory] += (block.fields || []).reduce(function(total, field) {
        return total + (['title', 'term', 'description'].includes(field.path) ? wordcount.countWords(field.text) : 0);
      }, 0);
    }
  });
  flush();
  if (!data.storyboard) {
    var extensions = data.pluginSelections && data.pluginSelections.extensions || [];
    ['resources', 'glossary'].forEach(function(category) {
      if (!extensions.includes(category)) return;
      var items = category === 'resources' ? data.resourceItems : data.glossaryItems;
      (items || []).forEach(function(item) {
        var title = category === 'resources' ? item.title : item.term;
        supplemental[category] += wordcount.countWords(title) + wordcount.countWords(item.description);
      });
    });
  }
  rows.unshift({ title: 'Course and menu', screens: null, words: courseWords });
  rows.push({ title: 'Resources', screens: null, words: supplemental.resources });
  rows.push({ title: 'Glossary', screens: null, words: supplemental.glossary });
  return rows;
}

function summaryTotal(rows) {
  return rows.reduce(function(total, row) { return total + row.words; }, 0);
}

function summaryTable(rows) {
  var totalScreens = rows.reduce(function(total, row) { return total + (row.screens === null ? 0 : row.screens); }, 0);
  var totalWords = summaryTotal(rows);

  var header = new docx.TableRow({
    tableHeader: true,
    children: ['Title', 'Screens', 'Wordcount', 'Duration', 'Comments'].map(function(label) {
      return new docx.TableCell({
        shading: { fill: COLORS.navy },
        children: [new docx.Paragraph({
          style: 'LightCourseReadOnly',
          alignment: docx.AlignmentType.CENTER,
          children: [new docx.TextRun({ text: label, bold: false, font: 'Anuphan', size: 18, color: COLORS.lime })]
        })]
      });
    })
  });

  var body = rows.map(function(row) {
    return new docx.TableRow({ children: [
      new docx.TableCell({ children: [new docx.Paragraph({ style: 'LightCourseReadOnly', children: [new docx.TextRun({ text: row.title, font: 'Anuphan', size: 18, color: COLORS.ink })] })] }),
      new docx.TableCell({ children: [new docx.Paragraph({ style: 'LightCourseReadOnly', alignment: docx.AlignmentType.CENTER,
        children: [new docx.TextRun({ text: row.screens === null ? '' : String(row.screens), font: 'Anuphan', size: 18, color: COLORS.ink })] })] }),
      new docx.TableCell({ children: [new docx.Paragraph({ style: 'LightCourseReadOnly', alignment: docx.AlignmentType.CENTER,
        children: [new docx.TextRun({ text: String(row.words), font: 'Anuphan', size: 18, color: COLORS.ink })] })] }),
      new docx.TableCell({ children: [new docx.Paragraph({ style: 'LightCourseReadOnly', alignment: docx.AlignmentType.CENTER,
        children: [new docx.TextRun({ text: row.screens === null ? '' : duration(row.words), font: 'Anuphan', size: 18, color: COLORS.ink })] })] }),
      new docx.TableCell({ children: [new docx.Paragraph({ style: 'LightCourseReadOnly', children: [new docx.TextRun({ text: '', font: 'Anuphan', size: 18 })] })] })
    ] });
  });

  body.push(new docx.TableRow({ children: ['TOTAL', String(totalScreens), String(totalWords), duration(totalWords), '']
    .map(function(value, index) {
      return new docx.TableCell({ shading: { fill: 'E5E5E5' },
        children: [new docx.Paragraph({ style: 'LightCourseReadOnly',
          alignment: index === 0 ? docx.AlignmentType.RIGHT : docx.AlignmentType.CENTER,
          children: [new docx.TextRun({ text: value, bold: true, font: 'Anuphan', size: 18, color: COLORS.ink })] })] });
    }) }));

  return new docx.Table({
    width: { size: 100, type: docx.WidthType.PERCENTAGE },
    borders: {
      top: { style: docx.BorderStyle.SINGLE, size: 6, color: COLORS.navy },
      bottom: { style: docx.BorderStyle.SINGLE, size: 6, color: COLORS.navy },
      left: { style: docx.BorderStyle.SINGLE, size: 6, color: COLORS.navy },
      right: { style: docx.BorderStyle.SINGLE, size: 6, color: COLORS.navy },
      insideHorizontal: { style: docx.BorderStyle.SINGLE, size: 6, color: COLORS.navy },
      insideVertical: { style: docx.BorderStyle.SINGLE, size: 6, color: COLORS.navy }
    },
    rows: [header].concat(body)
  });
}

function summary(rows) {
  return [
    new docx.Paragraph({
      heading: docx.HeadingLevel.HEADING_2,
      pageBreakBefore: true,
      spacing: { before: 240, after: 120 },
      children: [new docx.TextRun({ text: 'WORD COUNT BREAKDOWN BY TOPIC', bold: false, font: 'Anuphan SemiBold', size: 24, color: COLORS.darkGreen })]
    }),
    summaryTable(rows)
  ];
}

module.exports = { COLORS: COLORS, footer: footer, dateStamp: dateStamp, duration: duration,
  countSummaryFields: countSummaryFields, summaryRows: summaryRows, summaryTotal: summaryTotal, summary: summary };
