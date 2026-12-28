/**
 * @fileoverview `iana_lookup_http_field` — a registered HTTP field (header or
 * trailer) name by exact name, or by keyword over names and comments, with its
 * registration status and Structured Field type. A miss is a result: many
 * widely used headers have no IANA entry.
 * @module mcp-server/tools/definitions/lookup-http-field
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getRegistryStore } from '@/services/registry/registry-store.js';
import { requireTable } from '@/services/registry/registry-tables.js';
import { compileQuery, matchesQuery, toSearchText } from '@/services/registry/search-text.js';
import type { RegistryRecord } from '@/services/registry/types.js';
import { startCallBudget } from '@/services/upstream/call-budget.js';
import {
  echo,
  exactFirst,
  initializeList,
  offsetIgnored,
  offsetListEnrichment,
  offsetPage,
} from '../shared/list-enrichment.js';
import {
  datesLine,
  inline,
  joinLines,
  quote,
  referenceLines,
  sourceLines,
} from '../shared/markdown.js';
import {
  blankAsUnset,
  formattedString,
  limitInput,
  offsetInput,
  optionalSearchInput,
  ReferenceSchema,
  rawStringInput,
  SourceSchema,
} from '../shared/schemas.js';

/** The sub-registry holding the field names. */
const FIELD_TABLE = 'field-names';

const STATUSES = ['permanent', 'provisional', 'deprecated', 'obsoleted'] as const;

function toField(record: RegistryRecord) {
  const { fields } = record;
  return {
    name: record.value ?? '',
    ...(fields.status ? { status: fields.status.toLowerCase() } : {}),
    ...(fields.structured ? { structured_type: fields.structured } : {}),
    ...(fields.comments ? { comments: fields.comments } : {}),
    references: record.references,
    ...(record.registered ? { registered: record.registered } : {}),
    ...(record.updated ? { updated: record.updated } : {}),
  };
}

/** Maximum rows in one result page. */
const MAX_RESULTS = 300;

export const lookupHttpField = tool('iana_lookup_http_field', {
  title: 'Look up an HTTP field name',
  description:
    'Look up a registered HTTP field (header or trailer) name. Pass exactly one of `name` (case-insensitive, e.g. "Cache-Status") or `keyword` (words matched against field names and comments). Returns the registration status — permanent, provisional, deprecated, or obsoleted — the Structured Field type when registered, and the defining reference. Many widely used headers are unregistered; a miss means only that IANA has no entry.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  inputAliases: { query: 'keyword', header: 'name', next_offset: 'offset' },
  input: z.object({
    name: rawStringInput(
      formattedString(
        /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/,
        'Pass one HTTP field name such as "Content-Type". For words, use keyword.',
      ).optional(),
      /^\s*(?:[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}:?\s*)?$/,
      (trimmed) => trimmed.replace(/:$/, ''),
    ).describe(
      'Exact field name, case-insensitive, e.g. "Content-Type" (a trailing ":" is ignored). Pass this or keyword, not both.',
    ),
    keyword: optionalSearchInput().describe(
      'Words matched as whole tokens against field names and registry comments, e.g. "cache". Pass this or name, not both.',
    ),
    status: blankAsUnset(z.enum(STATUSES).optional(), (trimmed) => trimmed.toLowerCase()).describe(
      'Keep only fields with this registration status. Applies to both modes.',
    ),
    limit: limitInput(MAX_RESULTS, 25),
    offset: offsetInput('keyword'),
  }),
  output: z.object({
    mode: z.enum(['name', 'keyword']).describe('Which lookup ran.'),
    found: z.boolean().describe('True when a registered field matched.'),
    fields: z
      .array(
        z
          .object({
            name: z.string().describe('The registered field name, registry casing.'),
            status: z
              .string()
              .optional()
              .describe('Lowercased: permanent, provisional, deprecated, or obsoleted.'),
            structured_type: z
              .string()
              .optional()
              .describe('Structured Field type (List, Dictionary, Item), when registered.'),
            comments: z.string().optional().describe('Registry comments.'),
            references: z.array(ReferenceSchema).describe('Defining references.'),
            registered: z.string().optional().describe('Registration date.'),
            updated: z.string().optional().describe('Last-updated date.'),
          })
          .describe('One registered HTTP field.'),
      )
      .describe('Matching fields: exact name hits first, then registry order.'),
    source: SourceSchema,
  }),
  enrichment: offsetListEnrichment,
  errors: [
    {
      reason: 'mode_required',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Neither or both of name and keyword were given.',
      recovery: 'Pass exactly one of name or keyword to iana_lookup_http_field.',
      severity: 'notice',
    },
    {
      reason: 'upstream_unreadable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The HTTP field registry file could not be fetched or parsed.',
      recovery:
        'The IANA HTTP field registry could not be read; retry iana_lookup_http_field shortly.',
      thrownBy: 'service',
    },
    {
      reason: 'pacer_shed',
      code: JsonRpcErrorCode.RateLimited,
      when: "This server's own iana.org request queue is too full for the call to start in time.",
      recovery:
        'Wait the retryAfter seconds given in this error, then call iana_lookup_http_field again.',
      retryable: true,
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const { limit, disclose } = initializeList(ctx, input.limit, MAX_RESULTS);
    input = { ...input, limit };
    if ((input.name === undefined) === (input.keyword === undefined)) {
      throw ctx.fail('mode_required', 'Pass exactly one of name or keyword.');
    }
    const budget = startCallBudget(ctx);
    const loaded = await getRegistryStore().getRegistry('http-fields', budget);
    const { records } = requireTable(loaded, FIELD_TABLE);
    const withStatus = (field: ReturnType<typeof toField>) =>
      input.status === undefined || field.status === input.status;
    const statusNote = input.status ? ` with status ${input.status}` : '';

    if (input.name !== undefined) {
      const wanted = input.name.toLowerCase();
      const named = records.filter((record) => record.value?.toLowerCase() === wanted).map(toField);
      const rows = named.filter(withStatus);
      const fields = rows.slice(0, input.limit);
      const more = rows.length > fields.length;
      const otherStatus = named.length > 0 && rows.length === 0;
      disclose({
        total: rows.length,
        shown: fields.length,
        cap: input.limit,
        more,
        fragments: [
          otherStatus &&
            `${input.name} is registered with status ${inline(named.map((field) => field.status ?? 'unrecorded').join(', '))}; the status filter ${input.status} excludes it.`,
          named.length === 0 &&
            `${input.name} has no IANA registration. Call iana_lookup_http_field with keyword set to part of the name to find related registered fields.`,
          more &&
            `Showing ${fields.length} of ${rows.length} rows for ${input.name}; raise limit (max ${MAX_RESULTS}) to see the rest.`,
          offsetIgnored(input.offset, 'keyword'),
        ],
      });
      return { mode: 'name' as const, found: fields.length > 0, fields, source: loaded.source };
    }

    const keyword = input.keyword ?? '';
    const query = compileQuery(keyword);
    const wanted = keyword.toLowerCase();
    const matches = records
      .filter((record) => matchesQuery(toSearchText(record.value, record.fields.comments), query))
      .map(toField)
      .filter(withStatus);
    const ranked = exactFirst(matches, (field) => field.name.toLowerCase() === wanted);
    const page = offsetPage(ranked, {
      offset: input.offset,
      limit: input.limit,
      max: MAX_RESULTS,
      noun: 'matching fields',
      narrow: 'add words to keyword to narrow',
    });
    const fields = page.items;
    disclose({
      total: ranked.length,
      shown: fields.length,
      cap: input.limit,
      more: page.nextOffset !== undefined,
      nextOffset: page.nextOffset,
      fragments: [
        ranked.length === 0 && `No registered field matched "${echo(keyword)}"${statusNote}.`,
        page.notice,
      ],
    });
    return { mode: 'keyword' as const, found: ranked.length > 0, fields, source: loaded.source };
  },

  format: (result) => {
    const lines = [`**Mode:** ${result.mode} · **Found:** ${result.found}`];
    for (const field of result.fields) {
      lines.push('', `### ${inline(field.name)}`);
      const facts = [
        `**Status:** ${field.status ? inline(field.status) : 'not recorded'}`,
        field.structured_type
          ? `**Structured type:** ${inline(field.structured_type)}`
          : '**Structured type:** none registered',
      ];
      lines.push(facts.join(' · '));
      const dates = datesLine(field);
      if (dates) lines.push(dates);
      if (field.comments) lines.push('**Comments:**', quote(field.comments));
      if (field.references.length > 0) {
        lines.push('**References:**', ...referenceLines(field.references));
      }
    }
    lines.push('', ...sourceLines(result.source));
    return [{ type: 'text', text: joinLines(lines) }];
  },
});
