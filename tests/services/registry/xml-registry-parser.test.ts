/**
 * @fileoverview Tests for the generic XML registry model: records, sub-registries,
 * notes, ranges, references, mixed-content flattening, sparse and port-less
 * rows, the structural drop of person data, email replacement, and the
 * unreadable-file cases. Fixtures are invented excerpts.
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { parseReference, parseXmlRegistry } from '@/services/registry/xml-registry-parser.js';
import {
  DOCTYPE_XML,
  EMPTY_SUBREGISTRY_XML,
  EMPTY_XML,
  HTTP_STATUS_XML,
  LEGACY_STUB_XML,
  MALFORMED_XML,
  MIB_MODULES_XML,
  NESTED_XML,
  PERSON_MARKERS,
  PORTS_XML,
  WRONG_ROOT_XML,
  YANG_MODULE_XML,
} from '../../fixtures/registry-xml.js';
import { asMcpError } from '../../shared/upstream-harness.js';

const URL_ = 'https://www.iana.org/assignments/example/example.xml';
const parse = (xml: string) => parseXmlRegistry(xml, URL_);

describe('document closure', () => {
  const opening =
    '<registry id="outer"><title>Outer</title><registry id="inner"><title>Inner</title>';
  const record = '<record><value>1</value></record>';
  const prefix = `${opening}${record}</registry>`;
  it.each([
    opening + record,
    prefix,
    `${prefix}<!-- </registry> -->`,
    `${prefix}</registry><extra/>`,
    `${prefix}</registry> trailing text`,
    `${prefix}</registry><??>`,
    `${prefix}</registry><?xml version="1.0"?>`,
  ])('rejects incomplete XML or invalid trailing content', (xml) => {
    expect(() => parse(xml)).toThrow(/closing tag|well-formed/);
  });
  it('accepts legal trailing XML constructs on populated and recordless registries', () => {
    const end = '</registry><!-- <registry/> --><?trailing note?> \r\n';
    expect(parse(prefix + end).recordCount).toBe(1);
    expect(parse(`<registry id="outer"><title>Outer</title>${end}`).recordCount).toBe(0);
  });
});

/** A one-record registry around raw record markup. */
const withRecord = (record: string, extra = '') =>
  `<registry id="x"><title>t</title>${extra}<record>${record}</record></registry>`;

const only = (xml: string) => {
  const record = parse(xml).root.records[0];
  if (!record) throw new Error('fixture has no root record');
  return record;
};

describe('registry shell', () => {
  it('preserves artwork spacing and paragraph boundaries in mixed field text', () => {
    const xml = withRecord(
      '<value>1</value><description><paragraph>First paragraph.</paragraph><paragraph>Second paragraph.</paragraph><artwork>  | bit | name    |\n\t| 0   | value   |\n\n  end</artwork><paragraph>After artwork.</paragraph></description>',
    );
    expect(only(xml).fields.description).toBe(
      'First paragraph.\n\nSecond paragraph.\n\n  | bit | name    |\n\t| 0   | value   |\n\n  end\n\nAfter artwork.',
    );
  });

  it('keeps artwork at either edge and removes nested person data', () => {
    const xml = withRecord(
      '<value>1</value><description><artwork>  first\n    second</artwork><paragraph>Text <contact>Private Contact</contact><xref type="person" data="private"/> stays.</paragraph><artwork>\tlast  column</artwork></description>',
    );
    expect(only(xml).fields.description).toBe(
      '  first\n    second\n\nText stays.\n\n\tlast  column',
    );
  });

  it('reads id, title, category, updated and the root rule and references', () => {
    const model = parse(NESTED_XML);
    expect(model).toMatchObject({
      id: 'example-parameters',
      title: 'Example Parameters',
      category: 'Example Protocol',
      updated: '2026-08-30',
    });
    expect(model.root).toMatchObject({
      id: 'example-parameters',
      registrationRule: 'Specification Required',
      updated: '2026-08-30',
    });
    expect(model.root.references).toEqual([
      { type: 'rfc', id: 'RFC 9999', url: 'https://www.rfc-editor.org/rfc/rfc9999.html' },
    ]);
  });

  it('omits category, updated and description when the file has none, with no files', () => {
    const model = parse(withRecord('<value>1</value>'));
    expect(model).not.toHaveProperty('category');
    expect(model).not.toHaveProperty('updated');
    expect(model.root).not.toHaveProperty('description');
    expect(model.root.files).toEqual([]);
    expect(model.title).toBe('t');
  });

  it('gives a missing title as an empty string', () => {
    expect(parse('<registry id="x"><record><value>1</value></record></registry>').title).toBe('');
  });

  it('ignores the XML declaration and the default namespace declaration', () => {
    expect(parse(HTTP_STATUS_XML).id).toBe('http-status-codes');
  });

  it('counts records across the root and every sub-registry', () => {
    expect(parse(NESTED_XML).recordCount).toBe(9);
    expect(parse(HTTP_STATUS_XML).recordCount).toBe(4);
    expect(parse(PORTS_XML).recordCount).toBe(5);
  });
});

describe('sub-registries', () => {
  const model = parse(NESTED_XML);

  it('lists sub-registries depth-first in document order', () => {
    expect(model.subregistries.map((table) => table.id)).toEqual([
      'alpha',
      'alpha-deep',
      'alpha-deeper',
      'beta',
    ]);
  });

  it('sets parentId only below the first nesting level', () => {
    const parents = Object.fromEntries(model.subregistries.map((t) => [t.id, t.parentId]));
    expect(parents).toEqual({
      alpha: undefined,
      'alpha-deep': 'alpha',
      'alpha-deeper': 'alpha-deep',
      beta: undefined,
    });
    expect(model.subregistries[0]).not.toHaveProperty('parentId');
  });

  it('keeps each table own title, rule, updated and records', () => {
    const alpha = model.subregistries[0];
    expect(alpha).toMatchObject({
      title: 'Alpha Values',
      registrationRule: 'Expert Review',
      updated: '2026-08-01',
    });
    expect(alpha?.records).toHaveLength(6);
    expect(model.subregistries[3]?.records).toHaveLength(1);
  });

  it('reads category from the root only', () => {
    const xml = `<registry id="x"><title>t</title><registry id="s"><title>s</title><category>Inner</category><record><value>1</value></record></registry></registry>`;
    expect(parse(xml)).not.toHaveProperty('category');
  });

  it('collects first-seen record element names as columns per table', () => {
    expect(model.subregistries[0]?.columns).toEqual(['value', 'name', 'description', 'file']);
    expect(model.subregistries[2]?.columns).toEqual(['value']);
    expect(model.root.columns).toEqual([]);
  });

  it('puts a sub-registry that only carries sub-registries in the list with no records', () => {
    const hollow = parse(EMPTY_SUBREGISTRY_XML);
    expect(hollow.recordCount).toBe(0);
    expect(hollow.subregistries.map((t) => t.id)).toEqual(['hollow-1']);
  });
});

describe('notes, footnotes and ranges', () => {
  it('does not suggest a scrubbed registry id as a target', () => {
    const note = '<note><xref type="registry" data="secret@example.org">guide</xref></note>';
    const table = parse(withRecord('<value>1</value>', note)).root;
    expect(table).not.toHaveProperty('noteRegistryTargets');
    expect(table.notes).toEqual([{ text: 'guide ([email removed])' }]);
  });

  it('extracts distinct registry xrefs from each table’s own notes in document order', () => {
    const model = parse(
      '<registry id="root"><title>t</title><note><xref type="registry" data="root-target"/></note><registry id="outer"><registry id="inner"><note><paragraph>See <xref type="registry" data="one"/> and <xref type="registry" data="two"/>.</paragraph><contact><xref type="registry" data="private"/></contact></note><note><xref type="registry" data="one"/><xref type="rfc" data="rfc1234"/></note></registry></registry></registry>',
    );
    expect(model.root.noteRegistryTargets).toEqual(['root-target']);
    expect(model.subregistries[0]).not.toHaveProperty('noteRegistryTargets');
    expect(model.subregistries[1]?.noteRegistryTargets).toEqual(['one', 'two']);
    expect(model.subregistries[1]?.notes[0]).toEqual({ text: 'See one and two.' });
  });

  const nested = parse(NESTED_XML);
  const alpha = nested.subregistries[0];

  it('reads a note with its anchor and title, mixed content flattened', () => {
    expect(alpha?.notes).toEqual([
      {
        anchor: 'alpha-1',
        title: 'NOTE',
        text: 'First line\nsecond line\n\nA paragraph\n\nAnother paragraph',
      },
    ]);
  });

  it('reads footnotes like notes', () => {
    expect(nested.subregistries[3]?.notes).toEqual([{ anchor: 'beta-fn', text: 'Beta footnote.' }]);
    expect(parse(HTTP_STATUS_XML).subregistries[0]?.notes).toEqual([
      { anchor: 'note1', text: 'Footnote text.' },
    ]);
  });

  it('renders inline xrefs inside notes as label (target)', () => {
    expect(nested.root.notes[0]?.text).toBe(
      'Root note with the spec (https://example.org/spec) and Other Registry (example-other).',
    );
    expect(parse(HTTP_STATUS_XML).root.notes[0]).toEqual({
      title: 'WARNING',
      text: 'Status codes are RFC9110, Section 15 defined.',
    });
  });

  it('drops an empty note', () => {
    const model = parse(withRecord('<value>1</value>', '<note anchor="a">   </note><note/>'));
    expect(model.root.notes).toEqual([]);
  });

  it('reads registration_ranges: range, procedure and optional note', () => {
    expect(alpha?.ranges).toEqual([
      { range: '0-223', procedure: 'Standards Action', note: 'Assigned by the working group.' },
      { range: '224-255', procedure: 'Private Use' },
    ]);
  });

  it('skips a range with no value and keeps one with no rule', () => {
    const model = parse(
      withRecord(
        '<value>1</value>',
        '<range><registration_rule>Orphan</registration_rule></range><range><value>1-5</value></range>',
      ),
    );
    expect(model.root.ranges).toEqual([{ range: '1-5' }]);
  });

  it('scrubs an email in a note title', () => {
    const model = parse(
      withRecord('<value>1</value>', '<note title="Mail person@example.org">x</note>'),
    );
    expect(model.root.notes[0]?.title).toBe('Mail [email removed]');
  });
});

describe('records', () => {
  it('brackets inline note anchors and preserves trailing bare and legacy alternatives', () => {
    const record = only(
      withRecord(
        '<value>192.0.0.0/24 <xref type="note" data="2"/></value><keyword>lang- (See <xref type="note" data="1"/>)</keyword><other>literal [3] and 200</other><draft>Value <xref type="rfc" data="rfc1234"/></draft>',
      ),
    );
    expect(record.fields).toEqual({
      value: '192.0.0.0/24 [2]',
      keyword: 'lang- (See [1])',
      other: 'literal [3] and 200',
      draft: 'Value RFC 1234',
    });
    expect(record.comparisonValues).toEqual({
      value: ['192.0.0.0/24 2', '192.0.0.0/24'],
      keyword: ['lang- (See 1)'],
    });
  });

  it('compares each repeated element and preserves the legacy spelling of the joined cell', () => {
    const record = only(
      withRecord(
        '<value>4</value><alias>one<br/>two <xref type="note" data="1"/></alias><alias>contact@example.org</alias><alias> </alias>',
      ),
    );
    expect(record.fields.alias).toBe('one\ntwo [1]\n[email removed]');
    expect(record.comparisonValues?.alias).toEqual([
      'one\ntwo 1\n[email removed]',
      'one\ntwo [1]',
      'one\ntwo 1',
      'one\ntwo',
      '[email removed]',
    ]);
    expect(record.comparisonValues).not.toHaveProperty('value');
  });

  it('resolves template file pointers independently of regular references and fields', () => {
    const model = parse(
      '<registry id="media-types"><title>t</title><registry id="a"><registry id="b"><record><value>4</value><file type="template" name="image/x-emf">image/emf</file><file type="template">application/atom+xml</file><file type="template" registry="other">prov/acd</file><file type="template">//example.org/template</file><file type="template">https://example.org/other</file><file type="template">mailto:person@example.org</file><file type="template">https://person@example.org</file><file type="template">javascript:alert(1)</file><file type="legacy">legacy</file><xref type="rfc" data="rfc1234"/></record></registry></registry></registry>',
    );
    const record = model.subregistries[1]?.records[0];
    const urls = [
      'https://www.iana.org/assignments/media-types/image/emf',
      'https://www.iana.org/assignments/media-types/application/atom%2Bxml',
      'https://www.iana.org/assignments/other/prov/acd',
      'https://example.org/template',
      'https://example.org/other',
    ];
    expect(record?.templateReferences).toEqual(
      urls.map((url) => ({ type: 'uri', id: url, url, label: 'template' })),
    );
    expect(record?.references.map(({ id }) => id)).toEqual(['RFC 1234']);
    expect(record?.fieldAttributes?.file?.name).toBe('image/x-emf');
    expect(record?.fields.file).toContain('image/emf\napplication/atom+xml\nprov/acd');
    expect(record?.searchText).not.toContain(' assignments ');
  });

  it('joins repeated cells while preserving an element’s own line breaks and scrubbing non-key text', () => {
    const record = only(
      withRecord(
        '<value>identifier@example.org</value><alias>one<br/>two</alias><alias>contact@example.org</alias><alias> </alias>',
      ),
    );
    expect(record.value).toBe('identifier@example.org');
    expect(record.fields.alias).toBe('one\ntwo\n[email removed]');
  });

  it('keeps repeated file text and only the first file attributes in the record fields', () => {
    const record = only(
      withRecord(
        '<value>1</value><file type="template" name="alias">image/emf</file><file type="template">other</file><xref type="rfc" data="rfc1234"/>',
      ),
    );
    expect(record.fields.file).toBe('image/emf\nother');
    expect(record.fieldAttributes?.file).toEqual({ type: 'template', name: 'alias' });
    expect(record.references.map(({ id }) => id)).toEqual(['RFC 1234']);
  });

  it('flattens child elements to fields keyed by element name, in record order', () => {
    const record = parse(HTTP_STATUS_XML).subregistries[0]?.records[0];
    expect(record?.fields).toEqual({ value: '200', description: 'OK' });
    expect(Object.keys(record?.fields ?? {})).toEqual(['value', 'description']);
    expect(record).not.toHaveProperty('comparisonValues');
    expect(record).not.toHaveProperty('templateReferences');
  });

  it('takes the key column from value, else number, else the first field', () => {
    expect(only(withRecord('<number>5</number><value>v</value><name>n</name>'))).toMatchObject({
      value: 'v',
      valueField: 'value',
    });
    expect(only(withRecord('<name>n</name><number>5</number>'))).toMatchObject({
      value: '5',
      valueField: 'number',
    });
    expect(only(withRecord('<name>n</name><description>d</description>'))).toMatchObject({
      value: 'n',
      valueField: 'name',
    });
  });

  it('reads the date and updated attributes as registered and updated', () => {
    const [first] = parse(PORTS_XML).root.records;
    expect(first).toMatchObject({ registered: '2001-02', updated: '2020-05-05' });
  });

  it('omits registered and updated for a record with neither', () => {
    const second = parse(PORTS_XML).root.records[1];
    expect(second).not.toHaveProperty('registered');
    expect(second).not.toHaveProperty('updated');
  });

  it('joins repeated elements with a newline and keeps first-occurrence attributes', () => {
    const record = parse(NESTED_XML).subregistries[0]?.records[5];
    expect(record?.fields.name).toBe('first\nsecond');
    expect(record?.fieldAttributes).toEqual({
      file: { type: 'template', name: 'alpha/two' },
    });
    expect(record?.fields.file).toBe('alpha/two');
  });

  it('omits an empty element from fields and columns', () => {
    const [first, , , , last] = parse(PORTS_XML).root.records;
    expect(last?.fields).not.toHaveProperty('name');
    expect(first?.fields.name).toBe('example-web');
  });

  it('omits fieldAttributes when no field element carried an attribute', () => {
    expect(only(withRecord('<value>1</value>'))).not.toHaveProperty('fieldAttributes');
  });

  it('builds padded whole-token search text over every field and reference id', () => {
    const record = parse(HTTP_STATUS_XML).subregistries[0]?.records[0];
    expect(record?.searchText).toBe(' 200 ok rfc 9110 ');
  });

  it('keeps the whole value of a long field (callers apply the caps)', () => {
    const long = 'word '.repeat(1_000).trim();
    expect(
      only(withRecord(`<value>1</value><description>${long}</description>`)).fields.description,
    ).toBe(long);
  });

  it('collapses inner whitespace and drops blank lines', () => {
    const xml = `<registry id="x"><title>  A
   B  </title><record><value> 1 </value><description>line1
      line2

   line3</description></record></registry>`;
    const model = parse(xml);
    expect(model.title).toBe('A\nB');
    expect(model.root.records[0]?.fields).toEqual({
      value: '1',
      description: 'line1\nline2\nline3',
    });
  });
});

describe('sparse, port-less and range rows', () => {
  it('keeps a record with no <value>, keyed by its first field, with no date', () => {
    const sparse = parse(NESTED_XML).subregistries[0]?.records[1];
    expect(sparse).toMatchObject({
      fields: { name: 'no-value-column', description: 'Sparse record: no value element, no date' },
      value: 'no-value-column',
      valueField: 'name',
    });
    expect(sparse).not.toHaveProperty('registered');
  });

  it('keeps a record that holds only an xref: no fields, no key, searchable by the reference', () => {
    const refOnly = parse(NESTED_XML).subregistries[0]?.records[2];
    expect(refOnly?.fields).toEqual({});
    expect(refOnly).not.toHaveProperty('value');
    expect(refOnly).not.toHaveProperty('valueField');
    expect(refOnly?.references).toHaveLength(1);
    expect(refOnly?.searchText).toBe(' rfc 9999 ');
  });

  it('keeps an empty <record/> with empty search text', () => {
    const empty = parse(NESTED_XML).subregistries[0]?.records[3];
    expect(empty).toEqual({ fields: {}, references: [], searchText: '' });
  });

  it('keeps a port-less row, keyed by its name', () => {
    const portless = parse(PORTS_XML).root.records[3];
    expect(portless?.fields).not.toHaveProperty('number');
    expect(portless).toMatchObject({ value: 'example-portless', valueField: 'name' });
  });

  it('keeps a range row verbatim in its key column and splits its tokens for search', () => {
    const range = parse(PORTS_XML).root.records[2];
    expect(range).toMatchObject({ value: '5000-5010', valueField: 'number' });
    expect(range?.searchText).toContain(' 5000 5010 ');
    const status = parse(HTTP_STATUS_XML).subregistries[0]?.records[2];
    expect(status?.value).toBe('105-199');
  });

  it('keeps parenthesised markers in the description', () => {
    expect(parse(HTTP_STATUS_XML).subregistries[0]?.records[3]?.fields.description).toBe(
      '(Unused)',
    );
  });
});

describe('mixed content', () => {
  const description = (inner: string) =>
    only(withRecord(`<value>1</value><description>${inner}</description>`)).fields.description;

  it('keeps the separated RFC sections and draft ids in old exact comparisons', () => {
    const mixed =
      '<xref type="rfc" data="rfc1" section="2"/><xref type="draft" data="RFC-doc-01" section="3"/>';
    const row = only(
      withRecord(`<spec>${mixed}<xref type="note" data="a"/></spec><spec>Added</spec>`),
    );
    const old = 'RFC 1, Section 2, draft-doc-01';
    expect([row.fields.spec, ...(row.comparisonValues?.spec ?? [])]).toEqual(
      expect.arrayContaining([old, `${old}[a]`, `${old}[a]\nAdded`]),
    );
  });

  it('separates independent references without changing artwork, prose separators or labels', () => {
    const rfc = '<xref type="rfc" data="rfc1843"/>';
    const draft = '<xref type="draft" data="RFC-example-01"/>';
    const errata = '<xref type="rfc-errata" data="1752"/>';
    expect(description(`${rfc}, ${rfc}${rfc}${rfc}`)).toBe(
      'RFC 1843, RFC 1843, RFC 1843, RFC 1843',
    );
    expect(description(`${rfc}${draft}; ${errata}<br/>${rfc}`)).toBe(
      'RFC 1843, draft-example-01; RFC Errata 1752\nRFC 1843',
    );
    expect(description(`<artwork>  ${rfc}${errata} \n</artwork>`)).toBe('  RFC 18431752 \n');
    expect(
      description(
        '<xref type="rfc-errata" data="23">fix</xref><xref type="uri" data="https://example.org">site</xref><xref type="registry" data="other">link</xref><xref type="text">more</xref><xref type="rfc-errata" data="unknown"/><xref type="note" data="3"/>',
      ),
    ).toBe('fix, site (https://example.org), link (other), more, unknown[3]');
  });

  it('separates a grouped citation from its neighbours without merging different RFCs', () => {
    const text = description(
      '<xref type="text">see</xref><xref type="rfc" data="rfc5475" section="6.2" label-format="of"/><xref type="rfc" data="rfc5475" section="3.8" label-format="bare"/><xref type="rfc" data="rfc5477" section="7.1"/><xref type="rfc-errata" data="1"/>',
    );
    expect(text).toBe('see, Sections 6.2, 3.8 of RFC 5475, RFC 5477, Section 7.1, RFC Errata 1');
  });

  it('keeps an explicit line break between section citations', () => {
    expect(
      description(
        '<xref type="rfc" data="rfc1122" section="1" label-format="of"/><br/><xref type="rfc" data="rfc1122" section="2" label-format="bare"/>',
      ),
    ).toBe('Section 1 of RFC 1122\n2');
  });

  it('renders an inline xref as its label, else its id', () => {
    const record = parse(NESTED_XML).subregistries[0]?.records[0];
    expect(record?.fields.description).toBe('Mixed RFC8446, Section 4.2 content\nafter the break');
    expect(description('see <xref type="rfc" data="rfc9110"/>.')).toBe('see RFC 9110.');
    expect(description('see <xref type="draft" data="draft-x-01"/>.')).toBe('see draft-x-01.');
  });

  it('appends the URL to a labelled uri xref and the id to a labelled registry xref', () => {
    expect(description('<xref type="uri" data="https://example.org/a">label</xref>')).toBe(
      'label (https://example.org/a)',
    );
    expect(description('<xref type="registry" data="foo">Bar</xref>')).toBe('Bar (foo)');
    expect(description('<xref type="registry" data="foo">foo table</xref>')).toBe('foo table');
  });

  it('turns <br/> into a newline and block elements into their own lines', () => {
    expect(description('one<br/>two')).toBe('one\ntwo');
    expect(
      description(
        '<paragraph>p1</paragraph><list><li>a</li><li>b</li></list><artwork>art</artwork>',
      ),
    ).toBe('p1\n\na\nb\n\nart');
  });

  it('decodes numeric character references once, leaving an escaped ampersand reference as text', () => {
    expect(description('&#233; &#x2014; &amp;#233;')).toBe('é — &#233;');
  });

  it('decodes named entities and CDATA', () => {
    expect(description('a &amp; b &lt;c&gt; &quot;q&quot; <![CDATA[<raw>]]>')).toBe(
      'a & b <c> "q" <raw>',
    );
  });
});

describe('references', () => {
  it.each([
    ['appendix="A.5"', 'RFC 9559, Appendix A.5'],
    ['table="26" label-format="of"', 'Table 26 of RFC 9559'],
    ['table="7" label-format="bare"', 'Table 7'],
    ['page="42" label-format="parens"', 'RFC 9559 (Page 42)'],
    ['appendix="A" label-format="bare"', 'Appendix A'],
    ['page="5" label-format="bare"', 'Page 5'],
    ['section="2" label-format="bare"', '2'],
  ])('renders %s in nested prose, notes and descriptions', (attrs, expected) => {
    const cite = `<xref type="rfc" data="rfc9559" ${attrs}/>`;
    const xml = withRecord(
      `<spec><paragraph><t>${cite}</t></paragraph></spec>`,
      `<note>${cite}</note><description>${cite}</description>`,
    );
    const { root } = parse(xml);
    expect(root.records[0]?.fields.spec).toBe(expected);
    expect(root.notes[0]?.text).toBe(expected);
    expect(root.description).toBe(expected);
  });

  it('renders normalized draft ids, respects labels, and groups only bare sections', () => {
    const draft = '<xref type="draft" data="RFC-doc-01"';
    const row = only(
      withRecord(
        `<spec>${draft} section="4.1"/>${draft} section="4.2" label-format="bare"/>${draft} table="7" label-format="bare"/>${draft} page="12">See above</xref></spec>`,
      ),
    );
    expect(row.fields.spec).toBe('draft-doc-01, Sections 4.1, 4.2, Table 7, See above');
    expect(row.fieldReferences).toMatchObject([
      { section: '4.1' },
      { section: '4.2' },
      { table: '7' },
      { page: '12', label: 'See above' },
    ]);
  });

  it.each(['page', 'appendix', 'table'])('scrubs %s before rendering and indexing', (key) => {
    const row = only(
      withRecord(`<value><xref type="rfc" data="rfc123" ${key}="person@example.org"/></value>`),
    );
    expect(row.fieldReferences).toMatchObject([{ [key]: '[email removed]' }]);
    expect(JSON.stringify(row)).not.toContain('person@example.org');
  });

  it('keeps field references separate from direct references, including those inside artwork', () => {
    const record = only(
      withRecord(
        '<value>1</value><description><list><li><xref type="rfc" data="RFC 0123">one</xref></li></list><artwork><xref type="rfc" data="rfc456"/></artwork></description><xref type="rfc" data="rfc789"/>',
      ),
    );
    expect(record.references.map((ref) => ref.id)).toEqual(['RFC 789']);
    expect(record).toMatchObject({
      fieldReferences: [{ id: 'RFC 123', label: 'one' }, { id: 'RFC 456' }],
    });
    expect(record.searchText).toContain(' 123 ');
  });

  it('scrubs xref attributes before using them in keys, comparisons, URLs or search text', () => {
    const record = only(
      withRecord(
        '<value><xref type="registry" data="secret@example.org">safe</xref></value><description><xref type="draft" data="draft-secret@example.org" section="secret@example.org"/><xref type="rfc" data="rfc1234" section="secret@example.org">see secret@example.org</xref><xref type="rfc-errata" data="secret@example.org"/></description>',
      ),
    );
    expect(JSON.stringify(record)).not.toContain('secret');
    expect(record).toMatchObject({
      fieldReferences: [
        { id: '[email removed]' },
        { id: '[email removed]', section: '[email removed]' },
        { id: 'RFC 1234', label: 'see [email removed]', section: '[email removed]' },
        { id: '[email removed]' },
      ],
    });
    expect(record.fieldReferences?.slice(0, 2).some((ref) => ref.url)).toBe(false);
  });

  it('collects a record direct-child xrefs, person xrefs dropped', () => {
    const record = parse(NESTED_XML).subregistries[0]?.records[0];
    expect(record?.references).toEqual([
      { type: 'rfc-errata', id: '1234', url: 'https://www.rfc-editor.org/errata/eid1234' },
      { type: 'note', id: 'alpha-1' },
      { type: 'text', id: 'Informal reference' },
    ]);
  });

  it('reads the section from the attribute, or from the label when there is no attribute', () => {
    const [ok, notFound] = parse(HTTP_STATUS_XML).subregistries[0]?.records ?? [];
    expect(ok?.references[0]).toMatchObject({ id: 'RFC 9110', section: '15.3.1' });
    expect(notFound?.references[0]).toMatchObject({ id: 'RFC 9110', section: '15.5.5' });
    expect(notFound?.references[0]).not.toHaveProperty('label');
  });

  it('normalizes rfc and draft references on a table', () => {
    const alpha = parse(NESTED_XML).subregistries[0];
    expect(alpha?.references).toEqual([
      {
        type: 'draft',
        id: 'draft-example-alpha-04',
        url: 'https://datatracker.ietf.org/doc/draft-example-alpha-04/',
      },
      {
        type: 'draft',
        id: 'draft-ietf-example-beta-12',
        url: 'https://datatracker.ietf.org/doc/draft-ietf-example-beta-12/',
      },
    ]);
  });

  describe('parseReference', () => {
    it.each([
      [
        { type: 'rfc', data: 'rfc 0793' },
        '',
        { type: 'rfc', id: 'RFC 793', url: 'https://www.rfc-editor.org/rfc/rfc793.html' },
      ],
      [
        { type: 'RFC', data: 'RFC1234', section: '3' },
        '',
        {
          type: 'rfc',
          id: 'RFC 1234',
          url: 'https://www.rfc-editor.org/rfc/rfc1234.html',
          section: '3',
        },
      ],
      [{ type: 'rfc', data: 'bcp14' }, '', { type: 'rfc', id: 'bcp14' }],
      [
        { type: 'rfc', data: 'rfc9110' },
        'RFC9110, §3.2',
        {
          type: 'rfc',
          id: 'RFC 9110',
          url: 'https://www.rfc-editor.org/rfc/rfc9110.html',
          section: '3.2',
        },
      ],
      [
        { type: 'rfc', data: 'rfc9110' },
        'Section A.1 of RFC 9110',
        {
          type: 'rfc',
          id: 'RFC 9110',
          url: 'https://www.rfc-editor.org/rfc/rfc9110.html',
          section: 'A.1',
          label: 'Section A.1 of RFC 9110',
        },
      ],
      [
        { type: 'rfc', data: 'rfc9110' },
        'the foo field',
        {
          type: 'rfc',
          id: 'RFC 9110',
          url: 'https://www.rfc-editor.org/rfc/rfc9110.html',
          label: 'the foo field',
        },
      ],
      [
        { type: 'draft', data: 'RFC-ietf-x-01' },
        '',
        {
          type: 'draft',
          id: 'draft-ietf-x-01',
          url: 'https://datatracker.ietf.org/doc/draft-ietf-x-01/',
        },
      ],
      [
        { type: 'uri', data: 'ftp://example.org/x' },
        '',
        { type: 'uri', id: 'ftp://example.org/x' },
      ],
      [
        { type: 'uri', data: 'https://example.org/x' },
        '',
        { type: 'uri', id: 'https://example.org/x', url: 'https://example.org/x' },
      ],
      [
        { type: 'registry', data: 'a b/c' },
        '',
        { type: 'registry', id: 'a b/c', url: 'https://www.iana.org/assignments/a%20b%2Fc' },
      ],
      [{ type: 'rfc-errata', data: 'abc' }, '', { type: 'rfc-errata', id: 'abc' }],
      [{ type: 'note', data: '3' }, '', { type: 'note', id: '3' }],
      [{ type: 'weird', data: 'zzz' }, '', { type: 'text', id: 'zzz' }],
      [{}, 'only a label', { type: 'text', id: 'only a label' }],
    ])('normalizes %j with label %j', (attrs, label, expected) => {
      expect(parseReference(attrs as Record<string, string>, label)).toEqual(expected);
    });

    it.each([
      [{ type: 'person', data: 'Example_Person' }, 'Example Person'],
      [{ type: 'PERSON', data: 'x' }, ''],
      [{ type: 'uri', data: 'mailto:person@example.org' }, ''],
      [{ type: 'uri', data: 'MAILTO:person@example.org' }, ''],
      [{ type: 'rfc', data: '' }, ''],
      [{ type: 'draft', data: '' }, ''],
      [{ type: 'registry', data: '' }, ''],
      [{ type: 'note', data: '' }, ''],
      [{}, ''],
    ])('returns nothing for %j', (attrs, label) => {
      expect(parseReference(attrs as Record<string, string>, label)).toBeUndefined();
    });

    it('scrubs an email-shaped id on a uri or text reference', () => {
      expect(
        parseReference({ type: 'uri', data: 'https://example.org/?to=person@example.org' }, '')?.id,
      ).toBe('https://example.org/?to=[email removed]');
      expect(parseReference({ type: 'text', data: 'see person@example.org' }, '')?.id).toBe(
        'see [email removed]',
      );
    });

    it('does not keep an email-shaped token in the url of a uri reference', () => {
      const ref = parseReference(
        { type: 'uri', data: 'https://example.org/?to=person@example.org' },
        '',
      );
      expect(ref?.url ?? '').not.toContain('person@example.org');
    });
  });
});

describe('person data never reaches the model', () => {
  const sweep = (value: unknown) => JSON.stringify(value);

  it.each([
    ['ports file (assignee, contact, controller xref, inline xref, people)', PORTS_XML],
    ['http status file (expert at two levels)', HTTP_STATUS_XML],
    ['nested file', NESTED_XML],
    ['YANG module registry (description address, people)', YANG_MODULE_XML],
    ['MIB module registry (sub-registry experts)', MIB_MODULES_XML],
  ])('%s', (_name, xml) => {
    const text = sweep(parse(xml));
    for (const marker of PERSON_MARKERS) expect(text).not.toContain(marker);
  });

  it('drops <assignee> and <contact> from a record, leaving no field for them', () => {
    const [first] = parse(PORTS_XML).root.records;
    expect(Object.keys(first?.fields ?? {})).toEqual(['name', 'protocol', 'number', 'description']);
    expect(first?.references.map((ref) => ref.id)).toEqual(['RFC 7230']);
  });

  it('drops <expert>, <people>, <assignee> and <contact> nested inside mixed content', () => {
    const model = parse(
      `<registry id="x"><title>t</title>
        <note>Reviewed by <expert>Example Expert</expert> then <contact>Example Contact</contact> done</note>
        <record><value>1</value><description>a <expert>Example Expert</expert> b <people><person>Example Person</person></people> c <assignee>Example Assignee</assignee> d</description></record>
      </registry>`,
    );
    expect(model.root.notes[0]?.text).toBe('Reviewed by then done');
    expect(model.root.records[0]?.fields.description).toBe('a b c d');
  });

  it('drops a person xref wherever it nests: record child, field text, sub-registry, note, range', () => {
    const model = parse(
      `<registry id="x"><title>t</title>
        <xref type="person" data="Example_Person"/>
        <note>by <xref type="person" data="Example_Person">Example Person</xref></note>
        <registry id="s"><title>s</title>
          <xref type="person" data="Example_Person"/>
          <range><value>1-2</value><note><xref type="person" data="Example_Person">Example Person</xref></note></range>
          <record><value>1</value><xref type="person" data="Example_Person"/><description>d <xref type="person" data="Example_Person">Example Person</xref></description></record>
        </registry>
      </registry>`,
    );
    expect(model.root.references).toEqual([]);
    expect(model.subregistries[0]?.references).toEqual([]);
    expect(model.subregistries[0]?.records[0]?.references).toEqual([]);
    const text = sweep(model);
    expect(text).not.toContain('Example Person');
    expect(text).not.toContain('Example_Person');
  });

  it('skips a <people> block inside a sub-registry without disturbing its records', () => {
    const model = parse(
      `<registry id="x"><title>t</title><registry id="s"><title>s</title><people><person id="P"><name>Example Person</name></person></people><record><value>1</value></record></registry></registry>`,
    );
    expect(model.subregistries[0]?.records).toHaveLength(1);
    expect(sweep(model)).not.toContain('Example Person');
  });
});

describe('email-shaped tokens', () => {
  it('replaces them in notes, field text and titles', () => {
    const model = parse(PORTS_XML);
    expect(model.root.notes[0]?.text).toBe(
      'Questions go to [email removed]. See RFC6335, Section 8.1.',
    );
    const nested = parse(NESTED_XML);
    expect(nested.subregistries[0]?.records[4]?.fields.description).toBe(
      'Reach the maintainers at [email removed]',
    );
    expect(
      parse(
        `<registry id="x"><title>Mail person@example.org</title><record><value>1</value></record></registry>`,
      ).title,
    ).toBe('Mail [email removed]');
  });

  it('keeps an email-shaped key column verbatim while scrubbing every other field', () => {
    const record = parse(NESTED_XML).subregistries[0]?.records[4];
    expect(record).toMatchObject({ value: 'bindkey@example.org', valueField: 'value' });
    expect(record?.fields.value).toBe('bindkey@example.org');
    expect(record?.fields.description).not.toContain('@');
  });

  it('keeps the key verbatim when the key column is number or the first field', () => {
    expect(
      only(withRecord('<number>a@example.org</number><name>b@example.org</name>')).fields,
    ).toEqual({
      number: 'a@example.org',
      name: '[email removed]',
    });
    expect(
      only(withRecord('<name>a@example.org</name><description>c@example.org</description>')).fields,
    ).toEqual({ name: 'a@example.org', description: '[email removed]' });
  });

  it('drops a mailto: xref instead of keeping it as a reference or inline text', () => {
    const record = only(
      withRecord(
        '<value>1</value><description>mail <xref type="uri" data="mailto:person@example.org">them</xref> now</description><xref type="uri" data="mailto:person@example.org"/>',
      ),
    );
    expect(record.references).toEqual([]);
    expect(record.fields.description).toBe('mail now');
  });
});

describe('unreadable files', () => {
  const failure = (xml: string) => asMcpError(catching(() => parse(xml)));

  function catching(fn: () => unknown): unknown {
    try {
      fn();
    } catch (error) {
      return error;
    }
    throw new Error('Expected a throw.');
  }

  it.each([
    ['a DOCTYPE', DOCTYPE_XML, /DOCTYPE/],
    ['a document that is not a registry', WRONG_ROOT_XML, /no <registry> root/],
    [
      'a record-less registry with no title',
      '<registry id="x"><updated>2026-01-01</updated></registry>',
      /parsed to zero records and has no registry title\.$/,
    ],
    [
      'a record-less registry whose <record> sits inside a <note>',
      '<registry id="x"><title>t</title><note>see <record><value>1</value></record></note></registry>',
      /parsed to zero records although it holds <record> elements\.$/,
    ],
    [
      'a registry truncated after its title',
      '<registry id="x"><title>t</title>',
      /not well-formed XML around its registry closing tag/,
    ],
    [
      'unbalanced markup that leaves no records',
      MALFORMED_XML,
      /not well-formed XML around its registry closing tag/,
    ],
    [
      'an unclosed title that swallows the records before a closed root',
      '<registry id="x"><title>t<record><value>1</value></record></registry>',
      /not well-formed XML around its registry closing tag/,
    ],
    [
      'a record-less registry with content after its closing tag',
      '<registry id="x"><title>t</title></registry><registry id="y"/>',
      /not well-formed XML around its registry closing tag/,
    ],
    ['an empty body', '', /no <registry> root/],
    [
      'an HTML error page',
      '<html><head><title>Page not found</title></head><body>404</body></html>',
      /no <registry> root/,
    ],
  ])('rejects %s as upstream_unreadable (ServiceUnavailable)', (_name, xml, message) => {
    const error = failure(xml);
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toMatchObject({ reason: 'upstream_unreadable', url: URL_ });
    expect(error.message).toMatch(message);
  });

  it('rejects a truncated file as not well-formed, with the parser error as cause', () => {
    const error = failure(
      `<registry id="x"><title>t</title><record><value>1</value></record><record><value>2</val`,
    );
    expect(error.message).toContain('not well-formed');
    expect(error.cause).toBeInstanceOf(Error);
  });

  it('does not expand a DOCTYPE entity even when the DOCTYPE is the only problem', () => {
    const error = failure(DOCTYPE_XML);
    expect(error.message).not.toContain('expanded');
  });

  it.each([
    [
      'after a comment that mentions <registry',
      '<?xml version="1.0"?>\n<!-- <registry --><!DOCTYPE registry [<!ENTITY example "expanded">]>\n<registry id="x"><title>&example;</title><record><value>1</value></record></registry>',
    ],
    [
      'inside the root, in lowercase',
      '<registry id="x"><title>t</title><!doctype registry [<!ENTITY example "expanded">]><record><value>&example;</value></record></registry>',
    ],
  ])('rejects a DOCTYPE placed %s, before any entity expands', (_name, xml) => {
    const error = failure(xml);
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toMatchObject({ reason: 'upstream_unreadable', url: URL_ });
    expect(error.message).toMatch(/DOCTYPE/);
    expect(error.message).not.toContain('expanded');
  });

  it('accepts a legacy stub: no records, the file pointer on the root table', () => {
    const model = parse(LEGACY_STUB_XML);
    expect(model.recordCount).toBe(0);
    expect(model.root.files).toEqual([
      {
        type: 'legacy',
        url: 'https://www.iana.org/assignments/example-legacy/example-legacy.txt',
      },
    ]);
    expect(model.updated).toBe('2026-09-17');
  });

  it('accepts an escaped DOCTYPE-looking string in field text', () => {
    const model = parse(
      `<registry id="x"><title>t</title><record><value>1</value><description>mentions &lt;!DOCTYPE html&gt; literally</description></record></registry>`,
    );
    expect(model.root.records[0]?.fields.description).toBe('mentions <!DOCTYPE html> literally');
  });
});

describe('record-less registries', () => {
  it('accepts a titled, well-formed registry with no records, sub-registries, or files', () => {
    const model = parse(EMPTY_XML);
    expect(model).toMatchObject({ id: 'example-empty', title: 'Example Empty Registry' });
    expect(model.recordCount).toBe(0);
    expect(model.subregistries).toEqual([]);
    expect(model.root.files).toEqual([]);
  });

  it('accepts whitespace inside and after the root closing tag', () => {
    expect(parse('<registry id="x"><title>t</title></registry >\n\n').recordCount).toBe(0);
  });

  it('reads a YANG module registry: rule, description with its module link, references', () => {
    const model = parse(YANG_MODULE_XML);
    expect(model).toMatchObject({
      id: 'example-yang-algs',
      title: 'YANG Module Example Algorithms',
      category: 'YANG Module Example',
      updated: '2026-09-01',
      recordCount: 0,
    });
    expect(model.root.registrationRule).toBe('Expert Review');
    expect(model.root.description).toBe(
      [
        'This module mirrors the',
        'Example Parameters (example-parameters) registry.',
        'Module file: https://www.iana.org/assignments/yang-parameters/example-yang-algs@2026-09-01.yang',
        'Questions go to [email removed].',
      ].join('\n'),
    );
    expect(model.root.references).toEqual([
      { type: 'rfc', id: 'RFC 9999', url: 'https://www.rfc-editor.org/rfc/rfc9999.html' },
    ]);
  });

  it('keeps a YANG file name in a uri xref id and url', () => {
    const data =
      'https://www.iana.org/assignments/yang-parameters/example-yang-algs@2026-09-01.yang';
    expect(parseReference({ type: 'uri', data }, '')).toEqual({ type: 'uri', id: data, url: data });
  });

  it('reads <file type="mib"> on each sub-registry as a link to the module at /assignments/<name>', () => {
    const model = parse(MIB_MODULES_XML);
    expect(model.recordCount).toBe(0);
    expect(model.root.files).toEqual([]);
    expect(model.subregistries.map((table) => [table.id, table.files])).toEqual([
      [
        'example-one-mib',
        [{ type: 'mib', url: 'https://www.iana.org/assignments/example-one-mib' }],
      ],
      [
        'example-two-mib',
        [{ type: 'mib', url: 'https://www.iana.org/assignments/example-two-mib' }],
      ],
    ]);
  });
});

describe('file pointers', () => {
  const filesOf = (inner: string, sub = '') =>
    parse(
      `<registry id="root-id"><title>t</title>${inner}${sub ? `<registry id="s"><title>s</title>${sub}</registry>` : ''}</registry>`,
    );

  it.each([
    [
      'a relative legacy file, path segments encoded, under the root registry',
      '<file type="legacy">sub dir/my file.txt</file>',
      { type: 'legacy', url: 'https://www.iana.org/assignments/root-id/sub%20dir/my%20file.txt' },
    ],
    [
      'an absolute http(s) URL, as given',
      '<file type="legacy">https://www.iana.org/assignments/x/y.txt</file>',
      { type: 'legacy', url: 'https://www.iana.org/assignments/x/y.txt' },
    ],
    [
      'a protocol-relative URL, on https',
      '<file>//www.iana.org/assignments/x/y.txt</file>',
      { url: 'https://www.iana.org/assignments/x/y.txt' },
    ],
    [
      'a file naming another registry, under that registry',
      '<file type="template" registry="other reg">a/b c</file>',
      { type: 'template', url: 'https://www.iana.org/assignments/other%20reg/a/b%20c' },
    ],
    [
      'a mib module, at /assignments/<name>',
      '<file type="mib">example-mib</file>',
      { type: 'mib', url: 'https://www.iana.org/assignments/example-mib' },
    ],
  ])('resolves %s', (_name, file, expected) => {
    expect(filesOf(file).root.files).toEqual([expected]);
  });

  it('resolves a sub-registry relative file under the root registry id', () => {
    expect(filesOf('', '<file type="legacy">inner.txt</file>').subregistries[0]?.files).toEqual([
      { type: 'legacy', url: 'https://www.iana.org/assignments/root-id/inner.txt' },
    ]);
  });

  it('reads every <file> in a <files> wrapper, in order, and skips an empty one', () => {
    expect(
      filesOf(
        '<files><file type="legacy">a.txt</file><file/><file type="legacy">b.txt</file></files>',
      ).root.files,
    ).toEqual([
      { type: 'legacy', url: 'https://www.iana.org/assignments/root-id/a.txt' },
      { type: 'legacy', url: 'https://www.iana.org/assignments/root-id/b.txt' },
    ]);
  });

  it('keeps the files of a table that also holds records', () => {
    const model = filesOf('<file type="text">notes.txt</file><record><value>1</value></record>');
    expect(model.recordCount).toBe(1);
    expect(model.root.files).toEqual([
      { type: 'text', url: 'https://www.iana.org/assignments/root-id/notes.txt' },
    ]);
  });
});
