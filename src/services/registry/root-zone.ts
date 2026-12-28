/**
 * @fileoverview Public fields of IANA's version 1 root-zone export.
 * @module services/registry/root-zone
 */
import { z } from '@cyanheads/mcp-ts-core';
import { upstreamUnreadable } from '../upstream/upstream-client.js';
import { scrubEmails } from './personal-data.js';

/** Closed vocabularies of the v1 export, used for both filters and results. */
export const tldStatuses = ['active', 'retired', 'reserved', 'eligible'] as const;
export const tldTypes = ['country-code', 'generic', 'special-use', 'test'] as const;

const eventDate = z
  .string()
  .regex(/^\d{4}(-\d{2}(-\d{2})?)?$/)
  .nullable();
const hostname = z.string().regex(/^[a-z0-9.-]+$/i);
// The default HTTP hostname check excludes real xn-- TLDs.
const webUrl = z.string().refine((value) => {
  const url = URL.parse(value);
  return (
    url !== null &&
    (url.protocol === 'http:' || url.protocol === 'https:') &&
    !url.username &&
    !url.password &&
    !value.includes('@')
  );
});

/**
 * Whitelist at every level. In particular, neither contacts nor manager
 * addresses enter the cache, even when a later export adds new keys.
 */
export const TldSchema = z
  .object({
    name: z
      .string()
      .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/)
      .describe('Lowercase ASCII label, including xn-- for internationalized names.'),
    ulabel: z.string().optional().describe('Unicode spelling of an internationalized label.'),
    type: z.enum(tldTypes).describe('IANA domain category.'),
    status: z.enum(tldStatuses).describe('Only active labels are delegated.'),
    purpose: z.string().optional().describe('Why the label is reserved or set aside.'),
    manager: z
      .object({
        organization: z
          .string()
          .nullable()
          .describe('Organization responsible for this TLD when recorded.'),
      })
      .nullable()
      .describe('TLD manager, null when absent.'),
    whois_server: hostname.nullable().describe('WHOIS hostname when recorded.'),
    rdap_base_urls: z
      .array(webUrl)
      .describe(
        'RDAP endpoints recorded in this export. For client discovery use the DNS bootstrap registry.',
      ),
    registration_url: webUrl.nullable().describe('Registration site when recorded.'),
    nameservers: z
      .array(
        z
          .object({
            name: hostname.describe('Authoritative server hostname.'),
            ipv4: z.array(z.ipv4()).describe('IPv4 glue addresses.'),
            ipv6: z.array(z.ipv6()).describe('IPv6 glue addresses.'),
          })
          .describe('Authoritative name server and glue.'),
      )
      .describe('Root-zone name servers.'),
    ds_records: z
      .array(
        z
          .object({
            key_tag: z.int().min(0).max(65535).describe('DNSKEY key tag.'),
            algorithm: z.int().min(0).max(255).describe('DNSSEC algorithm number.'),
            digest_type: z.int().min(0).max(255).describe('DS digest type number.'),
            digest: z
              .string()
              .regex(/^(?:[a-f0-9]{2})+$/)
              .describe('Hexadecimal digest.'),
          })
          .describe('Delegation signer record.'),
      )
      .describe('DS records in the root zone. Empty for unsigned and undelegated names.'),
    events: z
      .object({
        delegation: eventDate.describe(
          'Delegation date at the recorded precision, possibly only a year.',
        ),
        revocation: eventDate.describe('Removal date at the recorded precision.'),
      })
      .describe('Recorded delegation events. Null dates are unknown.'),
    last_updated: z.iso.date().nullable().describe('Last update of this entry when recorded.'),
    remarks: z.string().optional().describe('IANA notes on special considerations.'),
    annotations: z
      .object({
        transliteration: z.string().optional().describe('Romanized spelling.'),
        translation: z.string().optional().describe('Meaning in English.'),
      })
      .describe('Language annotations where available.'),
    iso3166_code: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .optional()
      .describe('ISO 3166-1 alpha-2 code for an internationalized country-code TLD.'),
  })
  .describe('A Root Zone Database entry, including undelegated names.');

const RootZoneSchema = z.object({
  meta: z.object({ generated: z.iso.datetime({ offset: true }), specversion: z.literal(1) }),
  domains: z.array(TldSchema).min(1),
});

/** Reject an unreadable export as a unit so a parse failure never becomes a lookup miss. */
export function parseRootZone(body: string) {
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch (cause) {
    throw upstreamUnreadable('The IANA root zone file is not valid JSON.', {}, { cause });
  }
  const parsed = RootZoneSchema.safeParse(raw);
  if (!parsed.success)
    throw upstreamUnreadable('The IANA root zone file does not match the version 1 format.');
  const names = new Set<string>();
  for (const row of parsed.data.domains) {
    if (names.has(row.name)) throw upstreamUnreadable('The IANA root zone file repeats a TLD.');
    names.add(row.name);
    if (row.manager?.organization) row.manager.organization = scrubEmails(row.manager.organization);
    if (row.remarks) row.remarks = scrubEmails(row.remarks);
    if (row.purpose) row.purpose = scrubEmails(row.purpose);
    if (row.ulabel) row.ulabel = scrubEmails(row.ulabel);
    const { annotations } = row;
    if (annotations.translation) annotations.translation = scrubEmails(annotations.translation);
    if (annotations.transliteration)
      annotations.transliteration = scrubEmails(annotations.transliteration);
  }
  return parsed.data;
}
