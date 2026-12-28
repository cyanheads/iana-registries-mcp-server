/**
 * @fileoverview `iana_get_registry_records` — read and filter records from any
 * IANA XML registry by id. Reads a known id without the protocol index (the
 * index helps fix casing and suggest parent registries on a miss), keys every row by
 * its table's key column, matches `value` against that column or the one
 * `field` names (signed ranges and scalar hex by number, byte sequences by
 * their width), names the other columns holding a value its key match left out,
 * ranks `contains` hits with an equal field first, pages whole records by limit, and binds
 * every cursor to the filters that minted it. A table's first page also carries
 * the registry root's notes and the tables it nests, and a registry id that
 * names a table inside another registry's file reads that table.
 * @module mcp-server/tools/definitions/get-registry-records
 */

import { type Context, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { decodeCursor, encodeCursor } from '@cyanheads/mcp-ts-core/utils';
import { addressMatcher } from '@/services/registry/address-matcher.js';
import {
  getRegistryStore,
  LANGUAGE_EXTENSIONS_URL,
  LANGUAGE_REGISTRY_URL,
  PEN_URL,
  type RegistryStore,
} from '@/services/registry/registry-store.js';
import { tablesOf } from '@/services/registry/registry-tables.js';
import type {
  Loaded,
  ProtocolIndex,
  RegistryRecord,
  RegistryTable,
  XmlRegistry,
} from '@/services/registry/types.js';
import { type CallBudget, startCallBudget } from '@/services/upstream/call-budget.js';
import { echo, initializeList, listEnrichment } from '../shared/list-enrichment.js';
import {
  datesLine,
  inline,
  joinLines,
  literal,
  quote,
  referenceLines,
  sourceLines,
} from '../shared/markdown.js';
import type { Holder } from '../shared/registry-record-match.js';
import { selectRegistryRecords } from '../shared/registry-table-selection.js';
import {
  formattedString,
  limitInput,
  optionalSearchInput,
  ReferenceSchema,
  rawStringInput,
  SourceSchema,
  trimmedStringInput,
} from '../shared/schemas.js';

/** A registry id or an iana.org/assignments URL (optionally with a `#<sub-registry>` fragment). */
const REGISTRY_INPUT =
  /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}|https?:\/\/(?:www\.)?iana\.org\/assignments\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}(?:\/[^\s#]*)?(?:#[A-Za-z0-9_][A-Za-z0-9_.-]{0,99})?)$/;
const REGISTRY_URL =
  /^https?:\/\/(?:www\.)?iana\.org\/assignments\/([A-Za-z0-9_][A-Za-z0-9_.-]{0,63})(?:\/[^\s#]*)?(?:#([A-Za-z0-9_][A-Za-z0-9_.-]{0,99}))?$/;
const SUBREGISTRY_INPUT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;

/** Only the trimmed text counts against the limit. Keep whitespace-only form fields valid. */
function optionalFilter(max: number) {
  return rawStringInput(
    z.string().max(max).optional(),
    new RegExp(String.raw`^\s*(?:\S(?:[\s\S]{0,${max - 2}}\S)?\s*)?$`),
  );
}

/** Ids IANA publishes only as plain text, each read by a curated tool. A `Map`, so a caller's id never reaches an object prototype. */
const PLAIN_TEXT_REGISTRIES: ReadonlyMap<string, { file: string; tool: string; example?: string }> =
  new Map([
    ['enterprise-numbers', { file: PEN_URL, tool: 'iana_lookup_pen' }],
    ['language-subtag-registry', { file: LANGUAGE_REGISTRY_URL, tool: 'iana_lookup_language_tag' }],
    [
      'language-tag-extensions-registry',
      {
        file: LANGUAGE_EXTENSIONS_URL,
        tool: 'iana_lookup_language_tag',
        example: ' with tag "en-u-ca-gregory"',
      },
    ],
  ]);

/** The registry date a cursor may carry; any other `u` is ignored. */
const CURSOR_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Splits the `registry` input into an id and an optional URL fragment. */
function parseRegistryInput(registry: string): { fragment?: string; id: string } {
  const match = REGISTRY_URL.exec(registry);
  if (!match?.[1]) return { id: registry };
  return { id: match[1], ...(match[2] ? { fragment: match[2] } : {}) };
}

/** A complete record, keyed by its table's key column when present. */
function toRecordOutput(entry: RegistryRecord, valueField: string | undefined) {
  const key =
    valueField !== undefined && Object.hasOwn(entry.fields, valueField)
      ? entry.fields[valueField]
      : undefined;
  return {
    ...(key !== undefined ? { value: key } : {}),
    fields: entry.fields,
    references: [
      ...entry.references,
      ...(entry.fieldReferences ?? []),
      ...(entry.templateReferences ?? []),
    ],
    ...(entry.registered ? { registered: entry.registered } : {}),
    ...(entry.updated ? { updated: entry.updated } : {}),
  };
}

type RecordOutput = ReturnType<typeof toRecordOutput>;

/**
 * The id of the sub-registry that `requested` names when the file read for it
 * has another root id, as when IANA moves a registry into a parent and serves
 * the parent's file at the old address; matched case-insensitively.
 */
function tableNamedBy(model: XmlRegistry, requested: string): string | undefined {
  const wanted = requested.toLowerCase();
  if (model.id.toLowerCase() === wanted) return;
  return model.subregistries.find((table) => table.id.toLowerCase() === wanted)?.id;
}

/** The tables nested directly in `table`; a sub-registry without `parentId` sits under the root. */
function nestedIn(model: XmlRegistry, table: RegistryTable): RegistryTable[] {
  const parentId = table === model.root ? undefined : table.id;
  return model.subregistries.filter((candidate) => candidate.parentId === parentId);
}

const tableInfo = (table: RegistryTable) => ({
  id: table.id,
  title: table.title,
  record_count: table.records.length,
});

const squash = (text: string) => text.replace(/\s+/g, '').toLowerCase();

/** `a`, `a and b`, `a, b, and c`. */
function listWords(words: readonly string[]): string {
  return words.length <= 2
    ? words.join(' and ')
    : `${words.slice(0, -1).join(', ')}, and ${words.at(-1)}`;
}

/** Every name in a recovery hint. */
const named = (names: readonly string[]) => names.map(inline).join(', ');

/** Column names and their distinct matching row counts. */
const countedColumns = (holders: readonly Holder[]) =>
  listWords(
    holders.map(({ name, rows }) => `${inline(name)} (${rows} ${rows === 1 ? 'row' : 'rows'})`),
  );

/** `{noun} a (2 rows) holds "v"` or `{noun}s a (2 rows) and b (1 row) hold "v"`. */
function holding(holders: readonly Holder[], value: string, noun: 'Column' | 'column'): string {
  const names = countedColumns(holders);
  return holders.length === 1
    ? `${noun} ${names} holds "${echo(value)}"`
    : `${noun}s ${names} hold "${echo(value)}"`;
}

/** The `field` setting that reaches the holders: the one column, or a pointer to the list. */
function fieldFor(holders: readonly Holder[]): string {
  const [only] = holders;
  return holders.length === 1 && only ? inline(only.name) : 'one of those columns';
}

/** The miss hint naming the other columns that hold `value`. */
const holdersHint = (holders: readonly Holder[], value: string) =>
  `${holding(holders, value, 'Column')}; call again with field set to ${fieldFor(holders)}.`;

/** The hit notice for rows a key match skipped because they have no `keyName` cell. */
const keylessHint = (holders: readonly Holder[], keyName: string, value: string) =>
  `Rows with no ${keyName} cell are left out of a key match, and ${holding(holders, value, 'column')} in them; call again with field set to ${fieldFor(holders)} to include them.`;

/** Describe the related registries an empty table names and how to read them. */
function noteTargetsHint(table: RegistryTable): string | undefined {
  const selected = table.id.toLowerCase();
  const targets = table.noteRegistryTargets?.filter((target) => target.toLowerCase() !== selected);
  if (!targets?.length) return;
  const routes = targets.map((id) => {
    const route = PLAIN_TEXT_REGISTRIES.get(id.toLowerCase());
    return route
      ? `${inline(id)} (call ${route.tool}${route.example ?? ''})`
      : `${inline(id)} (try iana_get_registry_records with registry set to "${inline(id)}")`;
  });
  return `Its notes point to ${listWords(routes)}.`;
}

/** Detects the decoder's rejection so the tool can name its `next_cursor` field in recovery. */
function isInvalidCursor(error: unknown): boolean {
  return (
    error instanceof McpError &&
    error.code === JsonRpcErrorCode.InvalidParams &&
    (error.data as { reason?: unknown } | undefined)?.reason === 'invalid_cursor'
  );
}

/** Short FNV-1a fingerprint of the filters a cursor belongs to. */
function filterKey(parts: readonly string[]): string {
  const text = JSON.stringify(parts);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** A table with no records that points at a file published outside the XML. */
const fileOnly = (table: RegistryTable) => table.records.length === 0 && table.files.length > 0;

/** These file-only bootstrap registries have corresponding lookups in the server. */
function rdapRecovery(id: string) {
  switch (id) {
    case 'rdap-asn':
      return 'Call iana_get_registry_records with registry "as-numbers", subregistry "as-numbers-1" (16-bit) or "as-numbers-2" (32-bit), and the AS number as value. Check the rdap column.';
    case 'rdap-ipv4':
    case 'rdap-ipv6':
      return `Call iana_get_registry_records with registry "${id === 'rdap-ipv4' ? 'ipv4-address-space' : 'ipv6-unicast-address-assignments'}" and the address as value. Check the rdap column.`;
    case 'rdap-object-tags':
      return 'Call iana_get_registry_records with registry "rdap-provider-object-tags" and the tag as value. Check the url column.';
    case 'rdap-dns':
      return 'Call iana_lookup_tld with the top-level domain as domain to read the recorded RDAP URLs. For RDAP client bootstrapping use the linked bootstrap file.';
  }
  return;
}

/** How a file-only table is published, by its first file's type. */
function publishedAs(table: RegistryTable): string {
  const type = table.files[0]?.type;
  if (type === 'legacy') return 'only as plain text';
  if (type === 'mib') return 'as a MIB module';
  return 'as a separate file';
}

/**
 * The index for the 404 retry, or `undefined` when it cannot be loaded. The
 * caller's cancellation, an exhausted budget, and a rate limit are rethrown:
 * those say "not now", not "no index".
 */
async function indexForRetry(
  store: RegistryStore,
  budget: CallBudget,
  ctx: Context,
): Promise<ProtocolIndex | undefined> {
  try {
    return (await store.getIndex(budget)).model;
  } catch (error) {
    const notNow =
      budget.signal.aborted ||
      (error instanceof McpError &&
        (error.code === JsonRpcErrorCode.Timeout || error.code === JsonRpcErrorCode.RateLimited));
    if (notNow) throw error;
    ctx.log.notice('Protocol index unavailable for the case-insensitive registry id retry', {
      error: error instanceof Error ? error.message : String(error),
    });
    return;
  }
}

/**
 * Reads `requested` without needing the index: a cached index fixes the id's
 * case first; otherwise the id is fetched as given, and only a 404 loads the
 * index for one case-insensitive retry. `undefined` when no registry answers.
 */
async function readRegistry(
  requested: string,
  budget: CallBudget,
  ctx: Context,
): Promise<Loaded<XmlRegistry> | undefined> {
  const store = getRegistryStore();
  const cached = store.cachedIndex();
  const first = cached?.registryIds.get(requested.toLowerCase()) ?? requested;
  const loaded = await store.findRegistry(first, budget);
  if (loaded || cached) return loaded;
  const index = await indexForRetry(store, budget, ctx);
  const canonical = index?.registryIds.get(requested.toLowerCase());
  return canonical && canonical !== first ? store.findRegistry(canonical, budget) : undefined;
}

/** One `<note>` or `<footnote>`, as `notes` and `registry_notes` return it. */
const NoteSchema = z
  .object({
    title: z.string().optional().describe('Note title, e.g. "WARNING".'),
    anchor: z.string().optional().describe('Anchor that note references point at.'),
    text: z.string().describe('Note text.'),
  })
  .describe('One registry note.');

/** Maximum rows in one result page. */
const MAX_RESULTS = 1_400;

export const getRegistryRecords = tool('iana_get_registry_records', {
  title: 'Read IANA registry records',
  description:
    'Read records from any IANA XML registry by id, e.g. registry "tls-parameters" with subregistry "tls-parameters-4" (TLS Cipher Suites), "protocol-numbers", "http-methods", or "cbor-tags"; an iana.org/assignments URL also works. Filter with `value` on the key column or the column `field` names: signed decimal points match exact cells, inclusive ranges and strict open bounds; scalar 0x points also compare with decimal cells and established bare-hex columns. Two-byte 0x points match byte-pair ranges and wildcards with their width preserved. Address fields compare IPv4 and IPv6 points and prefixes with covering blocks, narrowest first. An implicit range-only key match yields a miss and a field pointer when another column holds the value exactly. Filter with `contains` for words in any field; records with an equal field come first. Filter IANA date stamps with changed_since. With no table selected, filters search across tables. A single unambiguous match returns records, otherwise choose a subregistry from the listing. Field names are the registry\'s XML element names (e.g. "rec" is the Recommended column). Large registries page through `cursor`. Find ids with iana_search_registries.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  inputAliases: {
    registry_id: 'registry',
    subregistry_id: 'subregistry',
    next_cursor: 'cursor',
    keyword: 'contains',
    query: 'contains',
  },
  input: z.object({
    registry: trimmedStringInput(
      formattedString(
        REGISTRY_INPUT,
        'Pass a registry id such as "tls-parameters" or its iana.org/assignments URL. Find ids with iana_search_registries.',
        200,
      ),
      new RegExp(String.raw`^\s*(?=\S{1,200}\s*$)${REGISTRY_INPUT.source.slice(1, -1)}\s*$`),
    ).describe(
      'Registry id, e.g. "tls-parameters", or its https://www.iana.org/assignments/<id> URL (a #fragment selects the sub-registry when subregistry is unset).',
    ),
    subregistry: rawStringInput(
      formattedString(
        SUBREGISTRY_INPUT,
        'Pass a sub-registry id such as "tls-parameters-4". Omit it and the filters to list ids in a multi-table registry.',
      ).optional(),
      new RegExp(String.raw`^\s*(?:${SUBREGISTRY_INPUT.source.slice(1, -1)}\s*)?$`),
    ).describe(
      'Sub-registry id, case-insensitive, e.g. "tls-parameters-4". Omit to search all populated tables with the supplied filters, or to list tables when several hold records and no filters are given.',
    ),
    value: optionalFilter(100).describe(
      'Match the key column named by value_field (value, else number, else first column), or field when set; case and whitespace are ignored. Signed decimal points compare without precision loss with exact integers, inclusive a-b or a to b ranges, and strict less than / greater than bounds. In IDNA and PRECIS codepoint columns, use U+00B7, 0x00B7 or 4–6 bare hex digits for a Unicode point or its covering range. Elsewhere, bare digits remain decimal. A scalar 0x point also compares with decimal cells and ranges, and with designated bare-hex columns in IEEE, PPP, SOCKS, Ethernet, X.25 and SigComp tables. Hex byte forms keep their written width: 0x1301, {0x13,0x01}, and 0x13 0x01 find 0x13,0x01; 0x0013 finds 0x00,0x13 but 0x13 does not. Two-byte points also match 0xHH,0xLL-MM, 0xHH,* and 0xAA-BB,* rows. Scalar hex ranges such as 0x11-0xff and literal range equality remain supported. In address, addr, and prefix columns, an IPv4 or IPv6 point or whole prefix can match a containing block. Repeated XML field elements can match individually. An implicit range-only match with an exact alternate-column hit returns a miss naming field; explicit field selection is authoritative.',
    ),
    field: optionalFilter(100).describe(
      'Column for value to match instead of the key column, case-insensitive, one of the names in columns: e.g. "type" for a DNS RR type mnemonic, or "name" for every row of a service name. Ignored without value.',
    ),
    contains: optionalSearchInput().describe(
      'Words matched as whole tokens against every field and reference id, e.g. "chacha20". Outside address lookups, records with a field equal to the words come first.',
    ),
    changed_since: rawStringInput(
      formattedString(
        z.regexes.date,
        'Use a valid calendar date in YYYY-MM-DD form. For example, 2026-01-01.',
      ).optional(),
      new RegExp(String.raw`^\s*(?:${z.regexes.date.source.slice(1, -1)}\s*)?$`),
    ).describe(
      'Keep records dated on or after YYYY-MM-DD. Use the first valid updated, registered, date or registration_date stamp. Month-only stamps count from the first day. Undated records are excluded. IANA stamps can miss changes and removed records are absent.',
    ),
    limit: limitInput(MAX_RESULTS, 25),
    cursor: optionalFilter(1_000).describe(
      'next_cursor from the previous page; reuse it only with the same registry, subregistry, value, field, contains and changed_since.',
    ),
  }),
  output: z.object({
    registry_id: z.string().describe('Registry id.'),
    registry_title: z.string().describe('Registry title.'),
    subregistry_id: z.string().optional().describe('Id of the sub-registry the records come from.'),
    subregistry_title: z.string().optional().describe('Title of that sub-registry.'),
    registration_procedure: z
      .string()
      .optional()
      .describe('Registration rule of the table read, or of the registry when listing.'),
    description: z
      .string()
      .optional()
      .describe(
        'Description of the table read, or of the registry when listing; a YANG module registry names its module file here.',
      ),
    references: z
      .array(ReferenceSchema)
      .optional()
      .describe('The documents that define the table read.'),
    registration_ranges: z
      .array(
        z
          .object({
            range: z.string().describe('Allocation range, e.g. "0x0000-0xBFFF".'),
            procedure: z.string().optional().describe('Registration procedure.'),
            note: z.string().optional().describe('Note on the range.'),
          })
          .describe('One allocation range.'),
      )
      .optional()
      .describe('Allocation ranges, when the table defines them.'),
    notes: z
      .array(NoteSchema)
      .describe('Notes of the table read (of the registry, when listing), first page only.'),
    registry_notes: z
      .array(NoteSchema)
      .optional()
      .describe(
        "The registry root's notes and footnotes, on the first page of a sub-registry read; records cite them by anchor.",
      ),
    notes_truncated: z
      .boolean()
      .optional()
      .describe('Indicates truncated notes when present; omitted for whole notes.'),
    columns: z.array(z.string()).describe('Field (XML element) names seen, in first-seen order.'),
    value_field: z
      .string()
      .optional()
      .describe(
        "The table's key column: each record's value comes from it, and the value filter matches it unless field names another.",
      ),
    records: z
      .array(
        z
          .object({
            value: z
              .string()
              .optional()
              .describe("The record's value_field cell; absent when the record has none."),
            fields: z
              .record(z.string(), z.string())
              .describe('Whole values keyed by XML element name.'),
            references: z
              .array(ReferenceSchema)
              .describe(
                'Direct references, distinct citations from fields, then registration template links.',
              ),
            registered: z.string().optional().describe('Registration date.'),
            updated: z.string().optional().describe('Last-updated date.'),
            cut_fields: z
              .array(z.string())
              .optional()
              .describe('Names of cut fields when present; omitted for whole records.'),
          })
          .describe('One registry record.'),
      )
      .describe(
        'Whole records up to limit. Address matches are ordered by the smallest covering block, with ties in registry order. Other contains results put equal fields first. All other records stay in registry order.',
      ),
    subregistries: z
      .array(
        z
          .object({
            id: z.string().describe('Pass as subregistry.'),
            title: z.string().describe('Sub-registry title.'),
            record_count: z.number().describe('Records it holds.'),
            match_count: z
              .number()
              .optional()
              .describe(
                'Direct matches before pagination in a filtered listing. Zero indicates an alternate-column hit.',
              ),
          })
          .describe('One sub-registry.'),
      )
      .optional()
      .describe(
        'Tables to read next: matching tables and alternate-column hits, all tables on a miss or unfiltered listing, or the tables nested directly in the table read, on its first page.',
      ),
    offset: z
      .number()
      .optional()
      .describe('Matching records before this page, on pages after the first.'),
    next_cursor: z
      .string()
      .optional()
      .describe('Pass as cursor, with the same filters, for the next page.'),
    source: SourceSchema,
  }),
  enrichment: listEnrichment,
  errors: [
    {
      reason: 'unknown_registry',
      code: JsonRpcErrorCode.NotFound,
      when: 'The registry XML returns 404 after any case retry. An indexed sub-registry id can be retried with its parent.',
      recovery:
        'Check the registry id spelling, or call iana_search_registries with a keyword to find the registry id.',
      severity: 'notice',
    },
    {
      reason: 'unknown_subregistry',
      code: JsonRpcErrorCode.NotFound,
      when: 'The subregistry id is not in this registry.',
      recovery:
        'Call iana_get_registry_records again with one of the sub-registry ids listed in this error.',
      severity: 'notice',
    },
    {
      reason: 'unknown_field',
      code: JsonRpcErrorCode.NotFound,
      when: 'The field, given with value, is absent from every table searched.',
      recovery:
        'Call iana_get_registry_records again with field set to one of the columns listed in this error, or without field.',
      severity: 'notice',
    },
    {
      reason: 'non_xml_registry',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The registry, or the sub-registry read, holds no XML records and points at a file published separately, such as plain text or a MIB module.',
      recovery:
        'This registry is published outside its XML. For language subtags call iana_lookup_language_tag, for language tag extensions call it with an extension-bearing tag such as en-u-ca-gregory, and for enterprise numbers call iana_lookup_pen. For RDAP bootstrap files follow the suggested registry or domain lookup. Otherwise read the named file or call iana_search_registries for a related XML registry.',
      severity: 'notice',
    },
    {
      reason: 'invalid_cursor',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The cursor is not one this tool returned: malformed, corrupted, or carrying an offset or limit that is not a whole number of zero or more.',
      recovery:
        'Pass the next_cursor value from the previous response unchanged, or omit cursor to start over.',
      severity: 'notice',
    },
    {
      reason: 'cursor_mismatch',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The cursor was minted for a different registry, subregistry, value, field, contains, or changed_since.',
      recovery:
        'Call iana_get_registry_records again without cursor, or reuse a next_cursor only with the filters that produced it.',
      severity: 'notice',
    },
    {
      reason: 'upstream_unreadable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The registry XML could not be read, was incomplete or malformed, or was larger than this server accepts.',
      recovery:
        'The IANA registry file could not be read; retry iana_get_registry_records in a minute.',
      thrownBy: 'service',
    },
    {
      reason: 'pacer_shed',
      code: JsonRpcErrorCode.RateLimited,
      when: "This server's own iana.org request queue is too full for the call to start in time.",
      recovery:
        'Wait the retryAfter seconds given in this error, then call iana_get_registry_records again.',
      retryable: true,
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const { limit, disclose } = initializeList(ctx, input.limit, MAX_RESULTS);
    input = { ...input, limit };
    const target = parseRegistryInput(input.registry);
    let cursor: ReturnType<typeof decodeCursor> | undefined;
    if (input.cursor !== undefined) {
      try {
        cursor = decodeCursor(input.cursor, ctx);
      } catch (error) {
        if (!isInvalidCursor(error)) throw error;
        throw ctx.fail(
          'invalid_cursor',
          'The cursor is expired, corrupted, or not one this tool returned.',
        );
      }
    }

    const plain = PLAIN_TEXT_REGISTRIES.get(target.id.toLowerCase());
    if (plain) {
      throw ctx.fail(
        'non_xml_registry',
        `${target.id} is published only as plain text (${plain.file}), not as an XML registry.`,
        {
          registry: target.id,
          file: plain.file,
          recovery: {
            hint: `Call ${plain.tool}${plain.example ?? ''} instead; it reads ${plain.file}.`,
          },
        },
      );
    }

    const budget = startCallBudget(ctx);
    const loaded = await readRegistry(target.id, budget, ctx);
    if (!loaded) {
      // The 404 retry already consulted the index. Never fetch it again for guidance.
      const wanted = target.id.toLowerCase();
      const parents = getRegistryStore()
        .cachedIndex()
        ?.entries.flatMap(({ registryId, subregistryId }) =>
          subregistryId?.toLowerCase() === wanted
            ? [`registry "${inline(registryId)}" and subregistry "${inline(subregistryId)}"`]
            : [],
        );
      throw ctx.fail('unknown_registry', `No IANA XML registry has the id "${target.id}".`, {
        registry: target.id,
        ...(parents?.length
          ? { recovery: { hint: `Call iana_get_registry_records with ${parents.join(' or ')}.` } }
          : {}),
      });
    }
    const { model, source } = loaded;
    const registryId = model.id;

    const tables = tablesOf(model);
    const selectable = tables.filter((table) => table !== model.root || table.records.length > 0);
    const requestedSub = input.subregistry ?? target.fragment ?? tableNamedBy(model, target.id);
    const withRecords = tables.filter((candidate) => candidate.records.length > 0);
    let selected: RegistryTable | undefined;
    if (requestedSub !== undefined) {
      const wanted = requestedSub.toLowerCase();
      selected = tables.find((candidate) => candidate.id.toLowerCase() === wanted);
      if (!selected) {
        const ids = selectable.map((candidate) => candidate.id);
        throw ctx.fail(
          'unknown_subregistry',
          `"${requestedSub}" is not a sub-registry of ${inline(registryId)}.`,
          {
            registry: registryId,
            subregistry: requestedSub,
            subregistries: ids,
            recovery: {
              hint:
                ids.length > 0
                  ? `Call iana_get_registry_records again with subregistry set to one of: ${named(ids)}.`
                  : `${inline(registryId)} has no sub-registries; call iana_get_registry_records again without subregistry.`,
            },
          },
        );
      }
    } else {
      const withFiles = tables.filter(fileOnly);
      if (withRecords.length === 1) selected = withRecords[0];
      else if (model.subregistries.length === 0) selected = model.root;
      else if (model.recordCount === 0 && withFiles.length === 1) selected = withFiles[0];
    }

    if (selected && fileOnly(selected)) {
      const tableId = selected.id;
      const urls = selected.files.map((file) => file.url);
      throw ctx.fail(
        'non_xml_registry',
        `${inline(tableId)} is published ${publishedAs(selected)} (${named(urls)}); its XML file holds no records.`,
        {
          registry: registryId,
          ...(selected === model.root ? {} : { subregistry: tableId }),
          file: urls[0],
          recovery: {
            hint:
              rdapRecovery(selected.id) ??
              `Read ${urls.map(inline).join(', ')} directly, or call iana_search_registries for a related XML registry.`,
          },
        },
      );
    }

    const offset = cursor?.offset ?? 0;
    const firstPage = offset === 0;
    const { discover, page, hits, undated, unknownField } = selectRegistryRecords(
      registryId,
      selected,
      withRecords,
      input,
      firstPage,
    );
    if (unknownField !== undefined) {
      const columns = selected?.columns ?? [
        ...new Set(withRecords.flatMap((candidate) => candidate.columns)),
      ];
      const tableId = selected?.id ?? registryId;
      throw ctx.fail(
        'unknown_field',
        `"${inline(echo(unknownField))}" is not a column of ${inline(tableId)}.`,
        {
          registry: registryId,
          ...(selected && selected !== model.root ? { subregistry: tableId } : {}),
          field: unknownField,
          columns,
          recovery: {
            hint:
              columns.length > 0
                ? `Call iana_get_registry_records again with field set to one of: ${named(columns)}.`
                : `${inline(tableId)} has no columns; call iana_get_registry_records again without field.`,
          },
        },
      );
    }

    /** Keep pre-cutoff cursor keys unchanged. Resolve discovery before checking the table binding. */
    const filters = [
      model.id,
      page?.table.id ?? '',
      squash(input.value ?? ''),
      input.contains ?? '',
      ...(input.contains === undefined ? [] : ['exact-first']),
      ...(page?.field === undefined ? [] : [page.field.toLowerCase()]),
      ...(input.changed_since === undefined ? [] : ['changed_since', input.changed_since]),
    ];
    const key = filterKey(filters);
    if (cursor && (!page || cursor.q !== key)) {
      throw ctx.fail(
        'cursor_mismatch',
        'This cursor was minted for a different registry, subregistry, value, field, contains, or changed_since.',
        { registry: registryId },
      );
    }
    const header = {
      registry_id: registryId,
      registry_title: model.title,
    };
    const ignoredField =
      input.field !== undefined &&
      input.value === undefined &&
      'field applies only with value; it was ignored.';
    const dateNotice =
      input.changed_since !== undefined &&
      `IANA stamps can miss changes and removed records are absent. Excluded ${undated} undated ${undated === 1 ? 'record' : 'records'} across the tables searched.`;

    if (!page) {
      const omitted = selectable.length - hits.length;
      const guidance = hits.length
        ? `${omitted} ${omitted === 1 ? 'table' : 'tables'} omitted. Call again with subregistry set to one of the listed ids.`
        : `This registry has ${selectable.length} sub-registries; call again with subregistry set to one of the listed ids.`;
      disclose({
        total: 0,
        shown: 0,
        cap: input.limit,
        more: false,
        fragments: [
          discover && !hits.length && 'No record in the searched tables matched the filters.',
          guidance,
          ...hits.map(
            (hit) =>
              input.value !== undefined &&
              hit.holders.length > 0 &&
              `${inline(hit.table.id)}: ${holdersHint(hit.holders, input.value)}`,
          ),
          ignoredField,
          dateNotice,
        ],
      });
      return {
        ...header,
        ...(model.root.registrationRule
          ? { registration_procedure: model.root.registrationRule }
          : {}),
        ...(model.root.description ? { description: model.root.description } : {}),
        notes: firstPage ? model.root.notes : [],
        columns: [],
        records: [],
        subregistries: hits.length
          ? hits.map((hit) => ({ ...tableInfo(hit.table), match_count: hit.matches.length }))
          : selectable.map(tableInfo),
        source,
      };
    }

    const {
      table,
      key: valueField,
      field,
      matches,
      holders,
      keylessHolders,
      tokenHolders,
      addressLookup,
    } = page;
    const isRoot = table === model.root;
    const column = field ?? valueField;
    const records: RecordOutput[] = matches
      .slice(offset, offset + input.limit)
      .map((record) => toRecordOutput(record, valueField));
    const nextOffset = offset + records.length;
    const more = nextOffset < matches.length;
    const nextCursor = more
      ? encodeCursor({
          offset: nextOffset,
          limit: input.limit,
          q: key,
          ...(source.registry_updated ? { u: source.registry_updated } : {}),
        })
      : undefined;

    const remaining = matches.length - nextOffset;
    const columnName = inline(column === undefined ? 'key' : column);
    const missed = listWords(
      [
        input.value !== undefined &&
          (addressLookup
            ? `has a covering block for "${echo(input.value)}" in ${columnName}`
            : `has ${columnName} "${echo(input.value)}"`),
        input.contains !== undefined && `contains "${echo(input.contains)}"`,
        input.changed_since !== undefined && `is dated on or after ${input.changed_since}`,
      ].filter((phrase): phrase is string => typeof phrase === 'string'),
    );
    const missHint =
      input.value === undefined
        ? input.changed_since === undefined
          ? 'Try fewer or different words.'
          : 'Try an earlier date or drop changed_since.'
        : holders.length > 0
          ? holdersHint(holders, input.value)
          : tokenHolders.length > 0
            ? `Whole tokens match in ${countedColumns(tokenHolders)}; replace value with contains and omit field and cursor.`
            : `Drop ${input.contains === undefined ? 'value' : 'a filter'}, or check the column names listed in columns.`;
    const keylessNotice =
      input.value !== undefined &&
      keylessHolders.length > 0 &&
      keylessHint(keylessHolders, columnName, input.value);
    const mintedFor =
      typeof cursor?.u === 'string' && CURSOR_DATE.test(cursor.u) ? cursor.u : undefined;
    const tableId = table.id;
    const registryNotes = firstPage && !isRoot ? model.root.notes : [];
    const nested = firstPage ? nestedIn(model, table) : [];
    let variableScopeNotice: string | undefined;
    if (
      registryId === 'ipv6-multicast-addresses' &&
      tableId !== 'variable' &&
      column === 'addr' &&
      addressLookup &&
      input.value !== undefined &&
      records.some((record) => record.fields.description === 'variable scope allocation')
    ) {
      const variable = model.subregistries.find((entry) => entry.id === 'variable');
      if (variable) {
        const match = addressMatcher(variable.id, 'addr', input.value, registryId);
        const point =
          match &&
          variable.records.find((entry) => {
            const address = entry.fields.addr;
            return address && match(address)?.span === 1n;
          })?.fields.addr;
        variableScopeNotice = `This address has a variable scope allocation. Call again with subregistry ${inline(variable.id)} and value ${inline(input.value)}${point ? ` (registered as ${inline(point)})` : ''}.`;
      }
    }
    disclose({
      total: matches.length,
      shown: records.length,
      cap: input.limit,
      more,
      fragments: [
        table.records.length === 0 &&
          (model.recordCount === 0
            ? `${inline(tableId)} publishes no records in its XML.`
            : `${inline(tableId)} holds no records.`),
        table.records.length === 0 && noteTargetsHint(table),
        table.records.length === 0 &&
          nested.length > 0 &&
          `It nests ${nested.length} ${nested.length === 1 ? 'table' : 'tables'}; call again with subregistry set to one of the listed ids.`,
        table.records.length > 0 &&
          matches.length === 0 &&
          `No record in ${inline(tableId)} ${missed}. ${missHint}`,
        keylessNotice,
        variableScopeNotice,
        discover && `Only ${inline(tableId)} matched the filters.`,
        ignoredField,
        dateNotice,
        matches.length > 0 &&
          offset >= matches.length &&
          `The cursor's offset ${offset} is past the ${matches.length} matching records; call again without cursor to start over.`,
        mintedFor !== undefined &&
          mintedFor !== (source.registry_updated ?? '') &&
          `The registry was updated since this cursor was minted (${inline(mintedFor)} → ${inline(source.registry_updated ?? 'no date')}); record offsets may have shifted.`,
        more &&
          `${remaining} more records match; pass next_cursor as cursor to continue${input.limit < MAX_RESULTS ? `, or raise limit (max ${MAX_RESULTS})` : ''}.`,
      ],
    });

    return {
      ...header,
      ...(isRoot ? {} : { subregistry_id: tableId, subregistry_title: table.title }),
      ...(table.registrationRule ? { registration_procedure: table.registrationRule } : {}),
      ...(table.description ? { description: table.description } : {}),
      ...(table.references.length > 0 ? { references: table.references } : {}),
      ...(table.ranges.length > 0 ? { registration_ranges: table.ranges } : {}),
      notes: firstPage ? table.notes : [],
      ...(registryNotes.length > 0 ? { registry_notes: registryNotes } : {}),
      columns: table.columns,
      ...(valueField === undefined ? {} : { value_field: valueField }),
      records,
      ...(nested.length > 0 ? { subregistries: nested.map(tableInfo) } : {}),
      ...(firstPage ? {} : { offset }),
      ...(nextCursor ? { next_cursor: nextCursor } : {}),
      source,
    };
  },

  format: (result) => {
    const whitespaceSensitive = (text: string) => /[\t\r\n]| {2}|^ | $|`/.test(text);
    const renderText = (text: string) => (whitespaceSensitive(text) ? literal(text) : quote(text));
    const lines = [`## ${inline(result.registry_title)} (${inline(result.registry_id)})`];
    const titled = (title: string | undefined) => (title ? ` — ${inline(title)}` : '');
    if (result.subregistry_id) {
      lines.push(
        `**Sub-registry:** ${inline(result.subregistry_id)}${titled(result.subregistry_title)}`,
      );
    }
    if (result.registration_procedure) {
      if (whitespaceSensitive(result.registration_procedure)) {
        lines.push('', '**Registration procedure:**', literal(result.registration_procedure));
      } else lines.push(`**Registration procedure:** ${inline(result.registration_procedure)}`);
    }
    if (result.description) {
      lines.push('', '**Description:**', renderText(result.description));
    }
    if (result.references?.length) {
      lines.push('**Registry references:**', ...referenceLines(result.references));
    }
    if (result.registration_ranges?.length) {
      lines.push('**Registration ranges:**');
      for (const range of result.registration_ranges) {
        if (
          [range.range, range.procedure, range.note].some(
            (text) => text !== undefined && whitespaceSensitive(text),
          )
        ) {
          lines.push('', '**Range:**', renderText(range.range));
          if (range.procedure) lines.push('**Procedure:**', renderText(range.procedure));
          if (range.note) lines.push('**Range note:**', renderText(range.note));
          continue;
        }
        const procedure = range.procedure ? ` — ${inline(range.procedure)}` : '';
        const note = range.note ? ` (${inline(range.note)})` : '';
        lines.push(`- ${inline(range.range)}${procedure}${note}`);
      }
    }
    const notes = [
      ...result.notes.map((note) => ({ label: 'Note', note })),
      ...(result.registry_notes ?? []).map((note) => ({ label: 'Registry note', note })),
    ];
    for (const { label, note } of notes) {
      const title = note.title ? ` (${inline(note.title)})` : '';
      const anchor = note.anchor ? ` [anchor ${inline(note.anchor)}]` : '';
      lines.push('', `**${label}${title}${anchor}:**`, renderText(note.text));
    }
    if (result.notes_truncated) {
      lines.push('*Notes were truncated (notes_truncated: true).*');
    }
    if (result.subregistries) {
      lines.push('', `**Sub-registries (${result.subregistries.length}):**`);
      for (const sub of result.subregistries) {
        const count = sub.match_count;
        const matched =
          count === undefined ? '' : `, ${count} ${count === 1 ? 'match' : 'matches'}`;
        lines.push(
          `- ${inline(sub.id)}${titled(sub.title)} (${sub.record_count} records${matched})`,
        );
      }
    }
    if (result.columns.length > 0) {
      const key = result.value_field ? ` · **Key column:** ${inline(result.value_field)}` : '';
      lines.push('', `**Columns:** ${result.columns.map(inline).join(', ')}${key}`);
    }
    const before = result.offset ?? 0;
    if (result.offset !== undefined) {
      lines.push('', `**Offset:** ${result.offset} (matching records before this page)`);
    }
    result.records.forEach((record, index) => {
      lines.push('', `#### ${inline(record.value ?? `Record ${before + index + 1}`)}`);
      for (const [name, text] of Object.entries(record.fields)) {
        if (name === result.value_field && text === record.value && !whitespaceSensitive(text))
          continue;
        if (whitespaceSensitive(text)) {
          lines.push('', `**${inline(name)}:**`, literal(text));
          continue;
        }
        const [first = '>', ...rest] = quote(text).split('\n');
        lines.push(`> **${inline(name)}:** ${first.slice(2)}`, ...rest);
      }
      const dates = datesLine(record);
      if (dates) lines.push(dates);
      if (record.cut_fields)
        lines.push(`**Cut fields:** ${record.cut_fields.map(inline).join(', ')}`);
      if (record.references.length > 0) {
        lines.push('**References:**', ...referenceLines(record.references, '', true));
      }
    });
    if (result.next_cursor) lines.push('', `**Next cursor:** \`${result.next_cursor}\``);
    lines.push('', ...sourceLines(result.source));
    return [{ type: 'text', text: joinLines(lines) }];
  },
});
