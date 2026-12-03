/**
 * @fileoverview Tests for the protocol-index page parser and its failure floor.
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  INDEX_MIN_ENTRIES,
  INDEX_MIN_REGISTRY_IDS,
  indexFloorError,
  parseProtocolIndex,
} from '@/services/registry/protocol-index-parser.js';
import {
  bigIndexHtml,
  categoryRow,
  entryRow,
  indexHtmlWith,
  indexPage,
  SMALL_INDEX_HTML,
} from '../../fixtures/protocol-index.js';

const URL_ = 'https://www.iana.org/protocols';

describe('parseProtocolIndex', () => {
  const index = parseProtocolIndex(SMALL_INDEX_HTML);
  const byTitle = (title: string) => index.entries.find((entry) => entry.title === title);

  it('reads one entry per registry or sub-registry row and counts category rows', () => {
    expect(index.entries).toHaveLength(5);
    expect(index.categoryCount).toBe(2);
  });

  it.each(['quoted', 'unquoted'])(
    'reads %s index attributes, retaining documents and omitting experts',
    (style) => {
      const attribute = (value: string) => (style === 'quoted' ? `"${value}"` : value);
      const page = indexPage(
        `<tr class=${attribute('dtable__group')}><td>DNS</td></tr>`,
        `<tr><td><div class=${attribute('reg-title')}><a href=${attribute('/assignments/dns-parameters#dns-parameters-4')}>RR TYPEs</a></div><div class=${attribute('reg-doc')}><a title="Domain names" data-doc-name=${attribute('RFC1035')} href=${attribute('/go/rfc1035')}>RFC 1035</a><span class=${attribute('iana-protocol-comment')}>Expert Review<br>Expert: <span title="Designated expert" class=${attribute('reg-expert')}>Example Reviewer</span></span></div></td></tr>`,
      );
      const parsed = parseProtocolIndex(page);
      expect(parsed.categoryCount).toBe(1);
      expect(parsed.entries).toMatchObject([
        {
          category: 'DNS',
          registryId: 'dns-parameters',
          subregistryId: 'dns-parameters-4',
          title: 'RR TYPEs',
          registrationProcedure: 'Expert Review; Expert:',
          definingDocuments: [
            { id: 'RFC1035', title: 'Domain names', url: 'https://www.iana.org/go/rfc1035' },
          ],
        },
      ]);
      expect(JSON.stringify(parsed.entries)).not.toContain('Example Reviewer');
    },
  );

  it('carries the category the row sits under, entity-decoded', () => {
    expect(byTitle('Example Parameters')?.category).toBe('Example & Category');
    expect(byTitle('Underscore Id')?.category).toBe('Second Category');
  });

  it('derives registry id, page URL and XML URL from the href', () => {
    expect(byTitle('Example Parameters')).toMatchObject({
      registryId: 'example-params',
      pageUrl: 'https://www.iana.org/assignments/example-params',
      xmlUrl: 'https://www.iana.org/assignments/example-params/example-params.xml',
    });
    expect(byTitle('Example Parameters')).not.toHaveProperty('subregistryId');
  });

  it('reads the fragment as the sub-registry id and keeps it on the page URL only', () => {
    expect(byTitle('Alpha <values>')).toMatchObject({
      registryId: 'example-params',
      subregistryId: 'alpha',
      pageUrl: 'https://www.iana.org/assignments/example-params#alpha',
      xmlUrl: 'https://www.iana.org/assignments/example-params/example-params.xml',
    });
  });

  it('takes the first path segment as the id when the href carries a file path', () => {
    expect(byTitle('Mixed Case Registry')).toMatchObject({
      registryId: 'Mixed-Case.Id_1',
      xmlUrl: 'https://www.iana.org/assignments/Mixed-Case.Id_1/Mixed-Case.Id_1.xml',
    });
  });

  it('accepts ids that start with an underscore', () => {
    expect(byTitle('Underscore Id')).toMatchObject({
      registryId: '_6tisch',
      subregistryId: 'sub-1',
      xmlUrl: 'https://www.iana.org/assignments/_6tisch/_6tisch.xml',
    });
  });

  it('skips rows whose href is outside /assignments/, has an invalid id, or has no id', () => {
    const titles = index.entries.map((entry) => entry.title);
    expect(titles).not.toContain('Elsewhere');
    expect(titles).not.toContain('Bad Id');
    expect(titles).not.toContain('No Id');
  });

  it('drops an invalid fragment but keeps the entry', () => {
    const page = indexPage(entryRow({ href: '/assignments/ok#bad frag', title: 'T' }));
    expect(parseProtocolIndex(page).entries[0]).toMatchObject({ registryId: 'ok' });
    expect(parseProtocolIndex(page).entries[0]).not.toHaveProperty('subregistryId');
  });

  it('decodes entities and strips markup in titles', () => {
    expect(byTitle('Alpha <values>')).toBeDefined();
    const page = indexPage(
      entryRow({ href: '/assignments/a', title: '<b>Bold</b> &amp; &#169; &nbsp;x' }),
    );
    expect(parseProtocolIndex(page).entries[0]?.title).toBe('Bold & © x');
  });

  it('keeps an entity named after an object member as written, in titles, categories, and procedures', () => {
    const page = indexPage(
      categoryRow('Group &constructor;'),
      entryRow({
        href: '/assignments/a',
        title: 'A &constructor; &CONSTRUCTOR; &__proto__; &tostring;',
        procedure: 'Expert &constructor; Review',
      }),
    );
    const [entry] = parseProtocolIndex(page).entries;
    expect(entry?.title).toBe('A &constructor; &CONSTRUCTOR; &__proto__; &tostring;');
    expect(entry?.category).toBe('Group &constructor;');
    expect(entry?.registrationProcedure).toBe('Expert &constructor; Review');
  });

  it('reads defining documents with id, entity-decoded title and an iana.org URL for site-relative links', () => {
    expect(byTitle('Example Parameters')?.definingDocuments).toEqual([
      { id: 'RFC9999', title: 'The Example & Spec', url: 'https://www.iana.org/go/rfc9999' },
      { id: 'RFC8888' },
    ]);
    expect(byTitle('Alpha <values>')?.definingDocuments).toEqual([]);
  });

  it('does not follow an absolute defining-document href', () => {
    const page = indexPage(
      entryRow({
        href: '/assignments/a',
        title: 'T',
        docs: [{ id: 'RFC1', href: 'https://elsewhere.example/doc' }],
      }),
    );
    expect(parseProtocolIndex(page).entries[0]?.definingDocuments).toEqual([{ id: 'RFC1' }]);
  });

  it('joins comment lines with "; " and removes designated-expert spans before reading any text', () => {
    const procedure = byTitle('Example Parameters')?.registrationProcedure;
    expect(procedure).toBe('Expert Review; Standards Action; Reviewer:');
    expect(procedure).not.toContain('Example Reviewer');
    expect(byTitle('Alpha <values>')?.registrationProcedure).toBe('Specification Required');
    expect(byTitle('Mixed Case Registry')).not.toHaveProperty('registrationProcedure');
  });

  it.each([
    ['an extra class on the span', 'class="reg-expert extra"'],
    ['the class listed second', 'class="extra reg-expert"'],
    ['single-quoted markup', "class='reg-expert'"],
  ])(
    'withholds the whole procedure when an expert span survives removal (%s)',
    (_name, attributes) => {
      const page = indexPage(
        entryRow({
          href: '/assignments/a',
          title: 'T',
          procedure: `Review <span ${attributes}>Example Reviewer</span> done`,
        }),
      );
      const entry = parseProtocolIndex(page).entries[0];
      expect(entry).not.toHaveProperty('registrationProcedure');
      expect(JSON.stringify(entry)).not.toContain('Example Reviewer');
    },
  );

  it('never leaks an expert name from nested expert spans', () => {
    const page = indexPage(
      entryRow({
        href: '/assignments/a',
        title: 'T',
        procedure:
          'Review <span class="reg-expert"><span class="reg-expert">Example Reviewer</span></span> done',
      }),
    );
    expect(JSON.stringify(parseProtocolIndex(page).entries[0])).not.toContain('Example Reviewer');
  });

  it('removes every expert span, not just the first', () => {
    const page = indexPage(
      entryRow({
        href: '/assignments/a',
        title: 'T',
        procedure:
          'Expert Review<br/>Experts: <span class="reg-expert">Example Reviewer</span>, <span class="reg-expert">Example Expert</span>',
      }),
    );
    const procedure = parseProtocolIndex(page).entries[0]?.registrationProcedure;
    expect(procedure).not.toContain('Example');
    expect(procedure).toBe('Expert Review; Experts: ,');
  });

  it('replaces email-shaped tokens in titles, categories and procedures', () => {
    const entry = byTitle('Mail [email removed]');
    expect(entry?.registrationProcedure).toBe('Contact [email removed]');
    const page = indexPage(
      categoryRow('Mail person@example.org'),
      entryRow({ href: '/assignments/a', title: 'T' }),
    );
    expect(parseProtocolIndex(page).entries[0]?.category).toBe('Mail [email removed]');
  });

  it('builds padded search text over title, category, registry id and sub-registry id', () => {
    expect(byTitle('Alpha <values>')?.searchText).toBe(
      ' alpha values example category example params alpha ',
    );
  });

  it('maps lowercase ids to the canonical spelling', () => {
    expect(index.registryIds.get('mixed-case.id_1')).toBe('Mixed-Case.Id_1');
    expect(index.registryIds.get('_6tisch')).toBe('_6tisch');
    expect(index.registryIds.has('Mixed-Case.Id_1')).toBe(false);
    expect([...index.registryIds.keys()].sort()).toEqual([
      '_6tisch',
      'example-params',
      'mixed-case.id_1',
      'with-email',
    ]);
  });

  it('reads an empty page as an empty index', () => {
    expect(parseProtocolIndex('<html></html>')).toEqual({
      entries: [],
      registryIds: new Map(),
      categoryCount: 0,
    });
  });

  it('reads rows with an empty category before the first category row', () => {
    const page = indexPage(entryRow({ href: '/assignments/a', title: 'T' }));
    expect(parseProtocolIndex(page).entries[0]?.category).toBe('');
  });
});

describe('parseProtocolIndex: a pair listed more than once', () => {
  const twice = indexPage(
    categoryRow('Interface Parameters'),
    entryRow({ href: '/assignments/smi-example#smi-example-5', title: 'ifType Definitions' }),
    entryRow({ href: '/assignments/smi-example#smi-example-6', title: 'Tunnel Types' }),
    categoryRow('Management &amp; Information'),
    entryRow({ href: '/assignments/smi-example', title: 'Example Numbers' }),
    entryRow({ href: '/assignments/smi-example#smi-example-5', title: 'ifType Definitions' }),
    categoryRow('Interface Parameters'),
    entryRow({ href: '/assignments/smi-example#smi-example-5', title: 'ifType Definitions' }),
  );
  const index = parseProtocolIndex(twice);
  const pairs = index.entries.map((entry) => `${entry.registryId}#${entry.subregistryId ?? ''}`);

  it('keeps one entry per registry/sub-registry pair, at its first position', () => {
    expect(pairs).toEqual([
      'smi-example#smi-example-5',
      'smi-example#smi-example-6',
      'smi-example#',
    ]);
    expect(index.categoryCount).toBe(3);
  });

  it('joins the categories it is listed under with "; ", each once, in index order', () => {
    expect(index.entries[0]).toMatchObject({
      title: 'ifType Definitions',
      category: 'Interface Parameters; Management & Information',
      pageUrl: 'https://www.iana.org/assignments/smi-example#smi-example-5',
    });
    expect(index.entries[1]?.category).toBe('Interface Parameters');
    expect(index.entries[2]?.category).toBe('Management & Information');
  });

  it('indexes the words of every category it is listed under', () => {
    expect(index.entries[0]?.searchText).toBe(
      ' iftype definitions interface parameters management information smi example smi example 5 if type ',
    );
  });

  it('shows the first listing and indexes every distinct title the pair is listed under', () => {
    const retitled = parseProtocolIndex(
      indexPage(
        categoryRow('Interface Parameters'),
        entryRow({
          href: '/assignments/smi-example#smi-example-5',
          title: 'ifType Definitions',
          procedure: 'Expert Review',
          docs: [{ id: 'RFC9999' }],
        }),
        categoryRow('Management'),
        entryRow({
          href: '/assignments/smi-example#smi-example-5',
          title: 'Interface Kinds',
          procedure: 'First Come First Served',
          docs: [{ id: 'RFC8888' }],
        }),
        entryRow({ href: '/assignments/smi-example#smi-example-5', title: 'Tunnel Sorts' }),
        entryRow({ href: '/assignments/smi-example#smi-example-5', title: 'Interface Kinds' }),
      ),
    );
    expect(retitled.entries).toHaveLength(1);
    expect(retitled.entries[0]).toMatchObject({
      title: 'ifType Definitions',
      category: 'Interface Parameters; Management',
      registrationProcedure: 'Expert Review',
      definingDocuments: [{ id: 'RFC9999' }],
    });
    expect(retitled.entries[0]?.searchText).toBe(
      ' iftype definitions interface kinds tunnel sorts interface parameters management smi example smi example 5 if type ',
    );
  });

  it('keeps a pair listed once as it was', () => {
    const once = parseProtocolIndex(
      indexPage(
        categoryRow('Interface Parameters'),
        entryRow({ href: '/assignments/smi-example#smi-example-6', title: 'Tunnel Types' }),
      ),
    );
    expect(once.entries[0]).toEqual(index.entries[1]);
  });
});

describe('linear-time scanning', () => {
  const TITLE = '<td><div class="reg-title"><a href="/assignments/a">T</a></div></td>';
  /** A row whose defining-document cell ends in `cell`, with no `>` after it. */
  const docCellRow = (cell: string) => `<tr>${TITLE}<td class="reg-doc">${cell}</tr>`;

  it.each([
    ['200,000 characters of unclosed <tr> rows', () => '<tr>x'.repeat(40_000)],
    [
      'a category row of 100,000 "<" with no ">"',
      () => `<tr class="dtable__group">${'<'.repeat(100_000)}</tr>`,
    ],
    [
      'a row of 40,000 title cells whose links never close',
      () => `<tr>${'<div class="reg-title"><a>'.repeat(40_000)}</tr>`,
    ],
    [
      'a title link with a 100,000-character attribute name',
      () =>
        `<tr><td><div class="reg-title"><a ${'a'.repeat(100_000)} href="/assignments/a">T</a></div></td></tr>`,
    ],
    [
      'a document cell of 1,000 doc links with no ">"',
      () => docCellRow('<a data-doc-name='.repeat(1_000)),
    ],
    [
      'a document cell of 20,000 unclosed expert spans',
      () => docCellRow('<span class="reg-expert">'.repeat(20_000)),
    ],
    [
      'a document cell of 40,000 "<span " sharing one ">"',
      () => docCellRow(`${'<span '.repeat(40_000)}>`),
    ],
    [
      'a document cell of 40,000 unclosed comment spans',
      () => docCellRow('<span class="iana-protocol-comment">'.repeat(40_000)),
    ],
    [
      'a procedure of 100,000 characters of "; " before its last word',
      () =>
        indexPage(
          entryRow({ href: '/assignments/a', title: 'T', procedure: `${'; '.repeat(50_000)}x` }),
        ),
    ],
  ])('parses %s in under 250 ms of thread CPU time', (_label, build) => {
    const html = build();
    const started = process.threadCpuUsage();
    parseProtocolIndex(html);
    const used = process.threadCpuUsage(started);
    expect((used.user + used.system) / 1_000).toBeLessThan(250);
  });

  it('still reads the title link and procedure from rows built for the timing cases', () => {
    const [named] = parseProtocolIndex(
      `<tr><td><div class="reg-title"><a ${'a'.repeat(1_000)} href="/assignments/a">T</a></div></td></tr>`,
    ).entries;
    expect(named).toMatchObject({ registryId: 'a', title: 'T' });
    const [trimmed] = parseProtocolIndex(
      indexPage(entryRow({ href: '/assignments/a', title: 'T', procedure: 'Expert Review; ; ' })),
    ).entries;
    expect(trimmed?.registrationProcedure).toBe('Expert Review');
  });
});

describe('indexFloorError', () => {
  it('accepts a page at the floor: 500 ids and 2,000 entries', () => {
    const index = parseProtocolIndex(indexHtmlWith(INDEX_MIN_REGISTRY_IDS, INDEX_MIN_ENTRIES));
    expect(index.registryIds.size).toBe(500);
    expect(index.entries).toHaveLength(2_000);
    expect(indexFloorError(index, URL_)).toBeUndefined();
  });

  it('accepts a full-size synthetic page', () => {
    expect(indexFloorError(parseProtocolIndex(bigIndexHtml()), URL_)).toBeUndefined();
  });

  it.each([
    ['one id short', 499, 2_000],
    ['one entry short', 500, 1_999],
    ['a short page', 20, 100],
  ])('rejects %s', (_name, ids, entries) => {
    const index = parseProtocolIndex(indexHtmlWith(ids, entries));
    const error = indexFloorError(index, URL_);
    expect(error).toBeDefined();
    expect(error?.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error?.data).toMatchObject({
      reason: 'index_unreadable',
      retryable: false,
      url: URL_,
      registryIds: ids,
      entries,
    });
    expect(error?.message).toContain(`${ids} registry ids and ${entries} entries`);
  });

  it('rejects an empty index and a page of the wrong shape', () => {
    expect(
      indexFloorError(parseProtocolIndex('<html><body>Maintenance</body></html>'), URL_)?.data,
    ).toMatchObject({ reason: 'index_unreadable', registryIds: 0, entries: 0 });
  });

  it('exposes the floor constants the design names', () => {
    expect(INDEX_MIN_REGISTRY_IDS).toBe(500);
    expect(INDEX_MIN_ENTRIES).toBe(2_000);
  });
});
