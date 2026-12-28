/**
 * @fileoverview Look up a final DNS label or page through IANA's Root Zone Database.
 * @module mcp-server/tools/definitions/lookup-tld
 */
import { isIP } from 'node:net';
import { domainToASCII, domainToUnicode } from 'node:url';
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getRegistryStore } from '@/services/registry/registry-store.js';
import { TldSchema, tldStatuses, tldTypes } from '@/services/registry/root-zone.js';
import { compileQuery, matchesQuery, toSearchText } from '@/services/registry/search-text.js';
import { startCallBudget } from '@/services/upstream/call-budget.js';
import {
  initializeList,
  offsetIgnored,
  offsetListEnrichment,
  offsetPage,
} from '../shared/list-enrichment.js';
import { inline, joinLines, quote, sourceLines, url } from '../shared/markdown.js';
import {
  blankAsUnset,
  limitInput,
  offsetInput,
  optionalSearchInput,
  SourceSchema,
} from '../shared/schemas.js';

const MAX_RESULTS = 500;
const DOMAIN_HINT =
  'Pass a TLD such as ".io" or a domain such as "example.com", without a URL, port or path.';

/** Reject URL syntax before IDNA conversion can discard it or decode a percent escape. */
function lastLabel(domain: string): string {
  if (/[\s\p{Cc}/#%?:@\\]/u.test(domain)) return '';
  const ascii = domainToASCII(domain.replace(/[。．｡]/g, '.').replace(/^\.|\.$/g, ''));
  if (!ascii || ascii.length > 253 || isIP(ascii)) return '';
  const labels = ascii.split('.');
  for (const label of labels) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return '';
    if (!label.startsWith('xn--')) continue;
    // Node can leave a malformed A-label unchanged in both conversion directions.
    const decoded = domainToUnicode(label);
    if (decoded === label || domainToASCII(decoded) !== label) return '';
  }
  return labels.at(-1) ?? '';
}

const lower = (text: string) => text.toLowerCase();

/** Registry entries include reserved and former delegations. Only active entries are in DNS. */
export const lookupTld = tool('iana_lookup_tld', {
  title: 'Look up a top-level domain',
  description:
    'Look up a TLD in the IANA Root Zone Database, including active, retired, eligible and reserved names. Pass domain for one final label, or combine keyword, type and status to list entries. Returns the manager, name servers, DS records, registration, WHOIS and RDAP details where recorded. A match does not imply an active delegation or registration of the full domain.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  inputAliases: { query: 'keyword', next_offset: 'offset' },
  input: z.object({
    domain: blankAsUnset(z.string(DOMAIN_HINT).min(1, DOMAIN_HINT).optional(), lastLabel).describe(
      'A TLD or domain name in Unicode or ASCII, e.g. ".io", "пример.рф." or "xn--p1ai". Only the last label is looked up. Use without listing filters.',
    ),
    keyword: optionalSearchInput().describe(
      'All words must match the manager organization, e.g. "Internet Computer Bureau".',
    ),
    type: blankAsUnset(z.enum(tldTypes).optional(), lower).describe(
      'List names in this IANA category.',
    ),
    status: blankAsUnset(z.enum(tldStatuses).optional(), lower).describe(
      'List names with this status. Only active names are delegated.',
    ),
    limit: limitInput(MAX_RESULTS, 25),
    offset: offsetInput('list'),
  }),
  output: z.object({
    mode: z.enum(['domain', 'list']).describe('Exact final label lookup or filtered listing.'),
    found: z
      .boolean()
      .describe(
        'True for a matching entry, even when the requested offset is past the last match.',
      ),
    tlds: z.array(TldSchema).describe('Matching entries in IANA file order.'),
    source: SourceSchema.omit({ registry_updated: true })
      .extend({
        generated: z.string().describe('UTC timestamp when IANA generated the file.'),
      })
      .describe('Root-zone export and cache freshness.'),
  }),
  enrichment: offsetListEnrichment,
  errors: [
    {
      reason: 'mode_required',
      code: JsonRpcErrorCode.ValidationError,
      when: 'No lookup mode was selected or a domain was combined with listing filters.',
      recovery: 'Pass domain alone, or list TLDs with at least one of keyword, type or status.',
      severity: 'notice',
    },
    {
      reason: 'upstream_unreadable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The root zone export could not be read and no usable cached copy is available.',
      recovery: 'The IANA root zone file could not be read. Retry iana_lookup_tld shortly.',
      thrownBy: 'service',
    },
    {
      reason: 'pacer_shed',
      code: JsonRpcErrorCode.RateLimited,
      when: 'The IANA request queue is too full for the call to start in time.',
      recovery: 'Wait the retryAfter seconds given in this error, then call iana_lookup_tld again.',
      retryable: true,
      thrownBy: 'service',
    },
  ],
  async handler(input, ctx) {
    const { limit, disclose } = initializeList(ctx, input.limit, MAX_RESULTS);
    const { domain, keyword, status, type, offset } = input;
    const listing = keyword !== undefined || type !== undefined || status !== undefined;
    if ((domain !== undefined) === listing)
      throw ctx.fail('mode_required', 'Choose a domain lookup or a filtered listing.');
    const { model, source } = await getRegistryStore().getRootZone(startCallBudget(ctx));
    const query = keyword && compileQuery(keyword);
    const matches = model.domains.filter((row) =>
      domain !== undefined
        ? row.name === domain
        : (!status || status === row.status) &&
          (!type || type === row.type) &&
          (!query || matchesQuery(toSearchText(row.manager?.organization ?? undefined), query)),
    );
    const page = offsetPage(matches, {
      limit,
      offset: listing ? offset : 0,
      max: MAX_RESULTS,
      noun: 'matching TLDs',
    });
    disclose({
      total: matches.length,
      shown: page.items.length,
      cap: limit,
      more: page.nextOffset !== undefined,
      nextOffset: page.nextOffset,
      fragments: [
        matches.length === 0 &&
          (domain
            ? `.${domain} is not listed in this IANA root zone file.`
            : 'No TLD matched these filters. Try fewer filters or words from the manager name.'),
        !listing && offsetIgnored(offset, 'list'),
        page.notice,
      ],
    });
    return {
      mode: listing ? ('list' as const) : ('domain' as const),
      found: matches.length > 0,
      tlds: structuredClone(page.items),
      source: { ...source, generated: model.meta.generated },
    };
  },
  format(result) {
    const lines = [`**Mode:** ${result.mode} · **Found:** ${result.found}`];
    for (const row of result.tlds) {
      const { annotations, events } = row;
      lines.push(
        '',
        `### .${row.name}${row.ulabel ? ` (.${inline(row.ulabel)})` : ''}`,
        `**Type:** ${row.type} · **Status:** ${row.status}`,
      );
      if (row.iso3166_code) lines.push(`**ISO 3166:** ${row.iso3166_code}`);
      if (annotations.transliteration)
        lines.push(`**Transliteration:** ${inline(annotations.transliteration)}`);
      if (annotations.translation)
        lines.push(`**Translation:** ${inline(annotations.translation)}`);
      if (row.purpose) lines.push('**Purpose:**', quote(row.purpose));
      lines.push(
        `**Manager:** ${row.manager?.organization ? inline(row.manager.organization) : 'not recorded'}`,
      );
      if (row.registration_url) lines.push(`**Registration:** ${url(row.registration_url)}`);
      if (row.whois_server) lines.push(`**WHOIS:** ${row.whois_server}`);
      lines.push(`**RDAP:** ${row.rdap_base_urls.map(url).join(', ') || 'none recorded'}`);
      lines.push(`**Name servers:** ${row.nameservers.length}`);
      for (const ns of row.nameservers)
        lines.push(
          `- ${ns.name} · IPv4: ${ns.ipv4.join(', ') || 'none'} · IPv6: ${ns.ipv6.join(', ') || 'none'}`,
        );
      lines.push(`**DS records:** ${row.ds_records.length}`);
      for (const ds of row.ds_records)
        lines.push(
          `- Key tag ${ds.key_tag}, algorithm ${ds.algorithm}, digest type ${ds.digest_type}: ${ds.digest}`,
        );
      lines.push(
        `**Delegated:** ${events.delegation ?? 'not recorded'} · **Revoked:** ${events.revocation ?? 'not recorded'} · **Updated:** ${row.last_updated ?? 'not recorded'}`,
      );
      if (row.remarks) lines.push('**Remarks:**', quote(row.remarks));
    }
    lines.push(
      '',
      `**Export generated:** ${result.source.generated}`,
      ...sourceLines(result.source),
    );
    return [{ type: 'text', text: joinLines(lines) }];
  },
});
