/**
 * @fileoverview `iana_get_rfc_status` — current status and relations of up to
 * 10 RFCs, Internet-Drafts, or BCP/STD/FYI series per call, from the RFC
 * Editor and the IETF Datatracker. Each id is classified and resolved on its
 * own, so one bad id never fails the batch: a miss is `found: false` with
 * guidance; an upstream failure, an id whose planned Datatracker requests do
 * not fit the call's request limit, or one that retries cut off at that limit,
 * lands in `failed[]`; and the call fails only when every id failed. The
 * series every RFC in a call belongs to comes from one shared membership read,
 * whose failure only leaves `is_also` out.
 * @module mcp-server/tools/definitions/get-rfc-status
 */

import { type Context, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  datatrackerPageUrl,
  getIetfDocService,
  revisionSuffix,
  rfcPageUrl,
} from '@/services/ietf/ietf-doc-service.js';
import { type CallBudget, startCallBudget } from '@/services/upstream/call-budget.js';
import { DATATRACKER_CALL_REQUESTS } from '@/services/upstream/upstream-client.js';
import { inline, url } from '../shared/markdown.js';
import { integerInput, normalizedInput } from '../shared/schemas.js';

/** Most ids one call resolves. */
const MAX_IDS = 10;
/** Most normalized, nonblank input items accepted before canonical deduplication. */
const MAX_INPUT_IDS = 1_000;

/** The `failed[].error` of an id the call's Datatracker request limit left unresolved. */
const REQUEST_LIMIT_MESSAGE = `Not resolved within this call's limit of ${DATATRACKER_CALL_REQUESTS} Datatracker requests. Call iana_get_rfc_status again with this id.`;

/**
 * `ids` preprocess: one string splits on commas, semicolons, and newlines;
 * citation brackets and section qualifiers stay with their document;
 * items are trimmed, a URL loses its query and fragment, blanks are dropped,
 * so the schema validates every normalized item before any work is selected.
 */
function splitIds(value: unknown): unknown {
  let items = value;
  if (typeof items === 'string') {
    const text = items.trim();
    if (text.startsWith('[')) {
      try {
        items = JSON.parse(text) as unknown;
      } catch {
        // A citation label is not a JSON array.
      }
    }
    if (typeof items === 'string') {
      const parts: string[] = [];
      let start = 0;
      let depth = 0;
      let delimiter = '';
      for (let i = 0; i <= text.length; i++) {
        const char = text[i];
        if (char === '[') depth++;
        else if (char === ']' && depth > 0) depth--;
        if (i !== text.length && (depth > 0 || (char !== ',' && char !== ';' && char !== '\n')))
          continue;
        const part = text.slice(start, i).trim();
        const previous = parts.at(-1);
        if (
          delimiter === ',' &&
          /^section\b/i.test(part) &&
          previous !== undefined &&
          previous.length <= 200 &&
          classify(previous).kind !== 'unsupported'
        ) {
          parts[parts.length - 1] = `${previous}, ${part}`;
        } else {
          parts.push(part);
        }
        delimiter = char ?? '';
        start = i + 1;
      }
      items = parts;
    }
  }
  if (!Array.isArray(items)) return items;
  return items
    .map((item: unknown) => (typeof item === 'string' ? withoutUrlTail(item.trim()) : item))
    .filter((item: unknown) => item !== '');
}

/**
 * A URL (text whose part before its first `?` or `#` holds a `/`) without its
 * query and fragment, which never change the document it names, so a long one
 * does not fail the per-id length limit; any other text as given.
 */
function withoutUrlTail(item: string): string {
  const tail = item.search(/[?#]/);
  return tail > 0 && item.lastIndexOf('/', tail) !== -1 ? item.slice(0, tail) : item;
}

/** The file extension a URL or file name may carry. */
const EXTENSION = String.raw`(?:\.(?:html|txt|json|pdf|xml))`;

/** What may end a URL: a trailing slash, then a query or fragment. */
const URL_END = String.raw`\/?(?:[?#]\S*)?$`;

/** "RFC 9110", "rfc9110", "RFC-9110", "9110", zero-padded forms. */
const RFC_ID = /^(?:rfc[\s-]?)?0*([1-9]\d{0,4})$/i;

/** An RFC file name, which needs its extension: "rfc2616.txt". */
const RFC_FILE = new RegExp(String.raw`^rfc0*([1-9]\d{0,4})${EXTENSION}$`, 'i');

/**
 * An RFC's URL on the RFC Editor (`/rfc/`, `/rfc/inline-errata/`, `/info/`, `/errata/`),
 * Datatracker (`/doc/`, `/doc/html/`), ietf.org (`/rfc/`), or tools.ietf.org
 * (`/html/`, `/rfc/`).
 */
const RFC_URL = new RegExp(
  String.raw`^(?:https?:\/\/)?(?:(?:www\.)?(?:rfc-editor\.org\/(?:rfc(?:\/inline-errata)?|info|errata)|datatracker\.ietf\.org\/doc(?:\/html)?|ietf\.org\/rfc)|tools\.ietf\.org\/(?:html|rfc))\/rfc0*([1-9]\d{0,4})${EXTENSION}?${URL_END}`,
  'i',
);

/** An RFC DOI, bare, prefixed by `doi:`, or on doi.org. */
const RFC_DOI = /^(?:doi:|https:\/\/doi\.org\/)?10\.17487\/rfc0*([1-9]\d{0,4})$/i;

/** A draft name or file name: "draft-ietf-httpbis-semantics-19", "draft-ietf-httpbis-semantics-19.txt". */
const DRAFT_NAME = new RegExp(`^(draft-[a-z0-9-]+?)${EXTENSION}?$`, 'i');

/**
 * A draft's URL on Datatracker (`/doc/`, `/doc/html/`, `/doc/id/`),
 * tools.ietf.org (`/html/`, `/id/`), or ietf.org (`/id/`, `/archive/id/`);
 * a `/NN/` revision path segment becomes a `-NN` suffix.
 */
const DRAFT_URL = new RegExp(
  String.raw`^(?:https?:\/\/)?(?:datatracker\.ietf\.org\/doc(?:\/html|\/id)?|tools\.ietf\.org\/(?:html|id)|(?:www\.)?ietf\.org\/(?:archive\/)?id)\/(draft-[a-z0-9-]+?)(?:${EXTENSION}|\/(\d{2}))?${URL_END}`,
  'i',
);

/** A BCP, STD, or FYI series number: "BCP 14", "bcp14", "BCP-14", "BCP0014". */
const SERIES = /^(bcp|std|fyi)[\s-]?0*([1-9]\d{0,4})$/i;

/**
 * A series' page on the RFC Editor (`/info/bcp14`) or Datatracker
 * (`/doc/bcp14/`, the `series.datatracker_url` this tool returns).
 */
const SERIES_URL = new RegExp(
  String.raw`^(?:https?:\/\/)?(?:(?:www\.)?rfc-editor\.org\/info|datatracker\.ietf\.org\/doc)\/(bcp|std|fyi)0*([1-9]\d{0,4})${EXTENSION}?${URL_END}`,
  'i',
);

type Requested = (
  | { id: string; kind: 'rfc'; number: number }
  | { id: string; kind: 'draft'; name: string }
  | { id: string; kind: 'series'; name: string }
  | { guidance: string; id: string; kind: 'unsupported' }
) & { sections?: Set<string> };

function classify(raw: string): Requested {
  let citation = raw;
  if (citation.startsWith('[') && citation.endsWith(']')) citation = citation.slice(1, -1).trim();
  const section = /,\s*Section\s+(\d+(?:\.\d+)*)$/i.exec(citation);
  if (section) citation = citation.slice(0, section.index).trim();
  if (citation.startsWith('[') && citation.endsWith(']') && !raw.endsWith(']'))
    citation = citation.slice(1, -1).trim();
  const sectionNumber = section?.[1];
  const metadata = sectionNumber ? { sections: new Set([sectionNumber]) } : {};
  const rfc =
    RFC_ID.exec(citation) ??
    RFC_FILE.exec(citation) ??
    RFC_URL.exec(citation) ??
    RFC_DOI.exec(citation);
  if (rfc) {
    const number = Number(rfc[1]);
    return { kind: 'rfc', id: `RFC ${number}`, number, ...metadata };
  }
  const draft = DRAFT_NAME.exec(citation.replace(/^I-D\./i, 'draft-')) ?? DRAFT_URL.exec(citation);
  if (draft) {
    const name = `${draft[1]}${draft[2] ? `-${draft[2]}` : ''}`.toLowerCase();
    return { kind: 'draft', id: name, name, ...metadata };
  }
  const series = SERIES.exec(citation) ?? SERIES_URL.exec(citation);
  if (series) {
    const prefix = `${series[1]}`.toLowerCase();
    const number = Number(series[2]);
    return {
      kind: 'series',
      id: `${prefix.toUpperCase()} ${number}`,
      name: `${prefix}${number}`,
      ...metadata,
    };
  }
  return {
    kind: 'unsupported',
    id: raw,
    guidance: `${raw} is not an RFC, Internet-Draft, or BCP/STD/FYI id. Pass an RFC number ("RFC 9110"), a draft name ("draft-ietf-httpbis-semantics-19"), a series number ("BCP 14"), an RFC or draft file name ("rfc9110.txt"), or the URL of an RFC or draft on datatracker.ietf.org, tools.ietf.org, or ietf.org, of an RFC on rfc-editor.org, or of a series at rfc-editor.org/info/ or datatracker.ietf.org/doc/.`,
  };
}

/**
 * Datatracker requests an id needs when every read answers first time: an RFC's
 * `doc.json`; a series' one `relateddocument` page; a draft's `doc.json` and two
 * `relateddocument` pages, plus the second `doc.json` a revision suffix costs.
 * The membership read a call's RFCs share is charged by {@link admit}.
 */
function plannedRequests(requested: Requested): number {
  switch (requested.kind) {
    case 'rfc':
    case 'series':
      return 1;
    case 'draft':
      return revisionSuffix(requested.name) ? 4 : 3;
    case 'unsupported':
      return 0;
  }
}

/**
 * The ids a call starts, chosen before any request: each id, in request order,
 * whose planned requests still fit the call's Datatracker limit. The first RFC
 * admitted also carries the one membership read every RFC in the call shares.
 * An id that does not fit is passed over, not a stop, since a later, cheaper id
 * may still fit. The first id always fits, so calling again with the ids left
 * out always starts at least one.
 */
function admit(requests: readonly Requested[]): Set<Requested> {
  let planned = 0;
  let membershipPlanned = false;
  return new Set(
    requests.filter((requested) => {
      const membership = requested.kind === 'rfc' && !membershipPlanned ? 1 : 0;
      const cost = plannedRequests(requested) + membership;
      if (planned + cost > DATATRACKER_CALL_REQUESTS) return false;
      planned += cost;
      if (membership > 0) membershipPlanned = true;
      return true;
    }),
  );
}

const GroupSchema = z
  .object({
    acronym: z.string().describe('E.g. "httpbis"; "none" for individual submissions.'),
    name: z.string().describe('Group name.'),
    type: z.string().describe('E.g. "WG", "RG", "Individual".'),
  })
  .describe('The responsible Datatracker group.');

const RfcSchema = z
  .object({
    status: z
      .string()
      .describe('Current status per the RFC Editor, e.g. "INTERNET STANDARD", "HISTORIC".'),
    published_status: z.string().describe('Status at publication, which may since have changed.'),
    stream: z.string().optional().describe('Stream, e.g. "IETF", "IRTF", "IAB", "ISE".'),
    group: GroupSchema.optional(),
    published: z.string().describe('Publication month and year, e.g. "June 2022".'),
    page_count: z.number().optional().describe('Page count.'),
    authors: z.array(z.string()).describe('Authors as published.'),
    obsoletes: z.array(z.string()).describe('RFCs this RFC obsoletes, e.g. "RFC 7230".'),
    obsoleted_by: z.array(z.string()).describe('RFCs that obsolete this RFC.'),
    updates: z.array(z.string()).describe('RFCs this RFC updates.'),
    updated_by: z.array(z.string()).describe('RFCs that update this RFC.'),
    is_also: z
      .array(z.string())
      .optional()
      .describe(
        'The BCP, STD, or FYI series it belongs to, e.g. "BCP 14"; empty when it is in none. Absent when series membership could not be read (see notice).',
      ),
    doi: z.string().describe('DOI, e.g. "10.17487/RFC9110".'),
    errata_url: z.string().optional().describe('Errata page, when errata exist.'),
    draft_name: z.string().optional().describe('The Internet-Draft it was published from.'),
    url: z.string().describe('The RFC on the RFC Editor site.'),
    datatracker_url: z.string().describe('The RFC on the IETF Datatracker.'),
  })
  .describe('Present when kind is rfc and found is true.');

const DraftSchema = z
  .object({
    rev: z.string().describe('Latest revision, e.g. "19".'),
    requested_revision: z
      .string()
      .optional()
      .describe('The revision suffix requested, when the draft was found without it.'),
    state: z.string().describe('E.g. "Active", "Expired", "Replaced", "RFC".'),
    iesg_state: z.string().optional().describe('IESG state, e.g. "RFC Published".'),
    rfceditor_state: z.string().optional().describe('RFC Editor queue state, when in the queue.'),
    stream: z.string().optional().describe('Stream, e.g. "IETF".'),
    group: GroupSchema.optional(),
    intended_std_level: z
      .string()
      .optional()
      .describe('Intended status, e.g. "Proposed Standard".'),
    last_updated: z.string().describe('Last-updated time, "YYYY-MM-DD HH:MM:SS".'),
    expires: z.string().optional().describe('Expiry time of the latest revision.'),
    replaced_by: z.array(z.string()).describe('Documents that replaced this draft.'),
    replaces: z.array(z.string()).describe('Documents this draft replaced.'),
    became_rfc: z.string().optional().describe('The RFC it became, e.g. "RFC 9110".'),
    datatracker_url: z.string().describe('The draft on the IETF Datatracker.'),
  })
  .describe('Present when kind is draft and found is true.');

const SeriesSchema = z
  .object({
    members: z.array(z.string()).describe('Member RFCs in ascending order, e.g. "RFC 2119".'),
    datatracker_url: z.string().describe('The series on the IETF Datatracker.'),
  })
  .describe('Present when kind is series and found is true.');

/** One `documents[]` entry. */
interface RfcDocument {
  draft?: z.infer<typeof DraftSchema>;
  found: boolean;
  guidance?: string;
  id: string;
  kind: Requested['kind'];
  rfc?: z.infer<typeof RfcSchema>;
  series?: z.infer<typeof SeriesSchema>;
  title?: string;
}

/**
 * One resolved id. `trackingUnavailable` marks an RFC whose Datatracker fields
 * are missing, and `seriesUnavailable` one whose series membership is.
 */
interface Resolved {
  document: RfcDocument;
  seriesUnavailable?: boolean;
  trackingUnavailable?: boolean;
}

/** The series of every RFC a call admitted, from the one membership read they share. */
type Membership = Promise<Map<number, string[]>>;

async function resolveRfc(
  requested: Extract<Requested, { kind: 'rfc' }>,
  budget: CallBudget,
  ctx: Context,
  membership: Membership,
): Promise<Resolved> {
  const service = getIetfDocService();
  const { id, number } = requested;
  const [editor, tracking, series] = await Promise.allSettled([
    service.getRfc(number, budget),
    service.getRfcTracking(number, budget),
    membership,
  ]);
  if (editor.status === 'rejected') throw editor.reason;
  const record = editor.value;
  if (!record) {
    return {
      document: {
        id,
        kind: 'rfc',
        found: false,
        guidance: `RFC ${number} is not published (never issued, or not yet assigned). Check the number; drafts go by their draft- name.`,
      },
    };
  }
  if (tracking.status === 'rejected' && !ctx.signal.aborted) {
    ctx.log.warning('Datatracker lookup failed for an RFC', {
      rfc: number,
      error: errorMessage(tracking.reason),
    });
  }
  const trackingValue = tracking.status === 'fulfilled' ? tracking.value : undefined;
  const isAlso = series.status === 'fulfilled' ? (series.value.get(number) ?? []) : undefined;
  return {
    document: {
      id,
      kind: 'rfc',
      found: true,
      ...(record.title ? { title: record.title } : {}),
      rfc: {
        status: record.status,
        published_status: record.publishedStatus,
        ...(trackingValue?.stream ? { stream: trackingValue.stream } : {}),
        ...(trackingValue?.group ? { group: trackingValue.group } : {}),
        published: record.published,
        ...(record.pageCount !== undefined ? { page_count: record.pageCount } : {}),
        authors: record.authors,
        obsoletes: record.obsoletes,
        obsoleted_by: record.obsoletedBy,
        updates: record.updates,
        updated_by: record.updatedBy,
        ...(isAlso ? { is_also: isAlso } : {}),
        doi: record.doi,
        ...(record.errataUrl ? { errata_url: record.errataUrl } : {}),
        ...(record.draftName ? { draft_name: record.draftName } : {}),
        url: rfcPageUrl(number),
        datatracker_url: datatrackerPageUrl(`rfc${number}`),
      },
    },
    trackingUnavailable: trackingValue === undefined,
    seriesUnavailable: isAlso === undefined,
  };
}

async function resolveSeries(
  requested: Extract<Requested, { kind: 'series' }>,
  budget: CallBudget,
): Promise<Resolved> {
  const { id, name } = requested;
  const members = await getIetfDocService().getSeriesMembers(name, budget);
  if (members.length === 0) {
    return {
      document: {
        id,
        kind: 'series',
        found: false,
        guidance: `${id} has no member RFCs: the number is unassigned, or the series no longer contains any RFC. Check the number.`,
      },
    };
  }
  return {
    document: {
      id,
      kind: 'series',
      found: true,
      series: { members, datatracker_url: datatrackerPageUrl(name) },
    },
  };
}

async function resolveDraft(
  requested: Extract<Requested, { kind: 'draft' }>,
  budget: CallBudget,
): Promise<Resolved> {
  const service = getIetfDocService();
  const found = await service.findDraft(requested.name, budget);
  if (!found) {
    return {
      document: {
        id: requested.id,
        kind: 'draft',
        found: false,
        guidance: `No Internet-Draft named ${requested.name}. Draft names look like draft-<source>-<group>-<topic>; a revision suffix such as -07 is optional.`,
      },
    };
  }
  const { draft, requestedRevision } = found;
  const relations = await service.getDraftRelations(draft.name, budget);
  const pastLatest =
    requestedRevision !== undefined && Number(requestedRevision) > Number(draft.rev);
  return {
    document: {
      id: draft.name,
      kind: 'draft',
      found: true,
      ...(pastLatest
        ? {
            guidance: `${draft.name} has no revision -${requestedRevision}; the latest is -${draft.rev}.`,
          }
        : {}),
      ...(draft.title ? { title: draft.title } : {}),
      draft: {
        rev: draft.rev,
        ...(requestedRevision ? { requested_revision: requestedRevision } : {}),
        state: draft.state,
        ...(draft.iesgState ? { iesg_state: draft.iesgState } : {}),
        ...(draft.rfceditorState ? { rfceditor_state: draft.rfceditorState } : {}),
        ...(draft.stream ? { stream: draft.stream } : {}),
        ...(draft.group ? { group: draft.group } : {}),
        ...(draft.intendedStdLevel ? { intended_std_level: draft.intendedStdLevel } : {}),
        last_updated: draft.lastUpdated,
        ...(draft.expires ? { expires: draft.expires } : {}),
        replaced_by: relations.replacedBy,
        replaces: relations.replaces,
        ...(relations.becameRfc ? { became_rfc: relations.becameRfc } : {}),
        datatracker_url: datatrackerPageUrl(draft.name),
      },
    },
  };
}

function resolve(
  requested: Requested,
  budget: CallBudget,
  ctx: Context,
  membership: Membership,
): Promise<Resolved> {
  switch (requested.kind) {
    case 'rfc':
      return resolveRfc(requested, budget, ctx, membership);
    case 'draft':
      return resolveDraft(requested, budget);
    case 'series':
      return resolveSeries(requested, budget);
    case 'unsupported':
      return Promise.resolve({
        document: {
          id: requested.id,
          kind: 'unsupported',
          found: false,
          guidance: requested.guidance,
        },
      });
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The `data.reason` of a classified failure, when it carries one. */
function reasonOf(error: unknown): string | undefined {
  const reason = error instanceof McpError ? error.data?.reason : undefined;
  return typeof reason === 'string' ? reason : undefined;
}

/** The `data.retryable` of a classified failure, when it states one. */
function retryableOf(error: unknown): boolean | undefined {
  const retryable = error instanceof McpError ? error.data?.retryable : undefined;
  return typeof retryable === 'boolean' ? retryable : undefined;
}

/** `none`, or the items joined, each made safe for one markdown line. */
function list(items: readonly string[], separator = ', '): string {
  return items.length > 0 ? items.map(inline).join(separator) : 'none';
}

function groupText(group: z.infer<typeof GroupSchema>): string {
  return `${inline(group.acronym)} (${inline(group.name)}, ${inline(group.type)})`;
}

const documentIdDescription =
  'One RFC number ("RFC 9110", "9110"), draft name (also I-D.<name>), series number ("BCP 14"), RFC or draft file name, RFC DOI (bare, doi:, or https://doi.org/), RFC Editor errata URL, or a URL of a form the tool description lists. Balanced citation brackets and a trailing ", Section 15.5.5" are accepted; sections are ignored with a notice because only document status is returned. A URL\'s query and fragment are dropped before this 200-character limit applies.';

export const getRfcStatus = tool('iana_get_rfc_status', {
  title: 'Get RFC, Internet-Draft, and series status',
  description: `Get the current status of up to ten distinct RFCs, Internet-Drafts, or BCP/STD/FYI series per page from up to 1,000 input items. Canonical aliases resolve once. When more remain, deferred_ids previews the next ten, deferred_count counts the whole remainder, and next_ids_offset continues the same original ids. Retry failed ids separately. Accepts "RFC 9110", "rfc9110", "9110", draft names with or without a revision suffix ("draft-ietf-httpbis-semantics-19"), series numbers ("BCP 14"), RFC and draft file names ("rfc9110.txt"), the URL of an RFC or draft on datatracker.ietf.org, tools.ietf.org, or ietf.org or of an RFC on rfc-editor.org, and a series URL at rfc-editor.org/info/ or datatracker.ietf.org/doc/ ("https://datatracker.ietf.org/doc/bcp14/"). RFCs return current and as-published status, stream, working group, obsoletes/obsoleted-by and updates/updated-by relations, the series they belong to, and the errata page; drafts return their state, IESG state, intended status, expiry, the document that replaced them, and the RFC they became; a series returns its member RFCs. Unknown ids return found: false. A call makes at most ${DATATRACKER_CALL_REQUESTS} Datatracker requests, retries included (an RFC or a series needs one, plus one per call for the RFCs' series; a draft three, or four with a revision suffix): each id is taken in request order if its requests still fit, and the others come back in failed with reason request_limit, to pass in another call.`,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    ids: normalizedInput(
      z.array(z.string().max(200).describe(documentIdDescription)).min(1).max(MAX_INPUT_IDS),
      splitIds,
      {
        type: undefined,
        items: undefined,
        minItems: undefined,
        maxItems: undefined,
        anyOf: [
          {
            type: 'array',
            minItems: 1,
            items: { type: 'string', description: documentIdDescription },
          },
          { type: 'string' },
        ],
      },
    ).describe(
      'Up to 1,000 normalized nonblank RFC, Internet-Draft, or series items; aliases are canonically deduplicated before selecting ten distinct ids. One comma-, semicolon-, or newline-separated string is also accepted. Resubmit the same ids with next_ids_offset as ids_offset to continue.',
    ),
    ids_offset: integerInput(z.number().int().min(0).default(0)).describe(
      'Number of canonically distinct ids to skip, default 0. Pass next_ids_offset with the same original ids to continue; retry failed ids separately.',
    ),
  }),
  output: z.object({
    total_ids: z
      .number()
      .describe('Total canonically distinct ids before ids_offset and the ten-id batch limit.'),
    deferred_ids: z
      .array(z.string().describe('One canonical id.'))
      .describe(
        'Preview of the next at most ten canonical ids, not the entire remainder; no upstream work started for these ids.',
      ),
    deferred_count: z
      .number()
      .describe(
        'All distinct ids remaining after this selected batch, including ids beyond the preview.',
      ),
    next_ids_offset: z
      .number()
      .optional()
      .describe(
        'Pass as ids_offset with the same original ids to resolve the next batch; absent at or past the end.',
      ),
    deferred_reason: z
      .literal('batch_limit')
      .optional()
      .describe('More distinct ids remain beyond the ten-id batch limit.'),
    deferred_guidance: z
      .string()
      .optional()
      .describe('How to continue the original id list and retry selected failed ids separately.'),
    documents: z
      .array(
        z
          .object({
            id: z
              .string()
              .describe(
                'As resolved: "RFC 9110", "BCP 14", or a draft name without revision; the id as given (a URL without its query or fragment) when unsupported, and the draft name as requested when no draft was found.',
              ),
            kind: z
              .enum(['rfc', 'draft', 'series', 'unsupported'])
              .describe(
                'How the id was read: an RFC, an Internet-Draft, a BCP/STD/FYI series, or unsupported text.',
              ),
            found: z
              .boolean()
              .describe('True when the document exists upstream, or the series has member RFCs.'),
            guidance: z
              .string()
              .optional()
              .describe(
                'Why nothing was found and what to pass instead; on a found draft, that the requested revision does not exist.',
              ),
            title: z.string().optional().describe('Document title.'),
            rfc: RfcSchema.optional(),
            draft: DraftSchema.optional(),
            series: SeriesSchema.optional(),
          })
          .describe('One requested document.'),
      )
      .describe('One entry per distinct requested id, in request order, excluding ids in failed.'),
    failed: z
      .array(
        z
          .object({
            id: z.string().describe('The document whose lookup failed.'),
            error: z.string().describe('What failed.'),
            reason: z
              .string()
              .optional()
              .describe(
                'Failure reason, when classified: "request_limit" (call again with this id now), or an upstream one such as "upstream_unreadable".',
              ),
            retryable: z
              .boolean()
              .optional()
              .describe(
                'Whether calling again with this id can succeed, when the failure states it: true for request_limit; false when the outcome repeats, such as an upstream redirect this server does not follow.',
              ),
          })
          .describe('One failed id.'),
      )
      .describe(
        "Ids whose lookup failed upstream or was cut by the call's request limit; the rest of the batch still answered.",
      ),
  }),
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        "Set when selected document citations carried ignored section qualifiers, ids were left unresolved at the call's Datatracker request limit, or Datatracker fields (stream and group, or series membership) were unavailable for some RFCs.",
      ),
  },
  errors: [
    {
      reason: 'upstream_unreadable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Every id failed because the RFC Editor or Datatracker sent a response that could not be read.',
      recovery:
        'The RFC Editor or Datatracker response could not be read; retry iana_get_rfc_status in a minute.',
      thrownBy: 'service',
    },
    {
      reason: 'pacer_shed',
      code: JsonRpcErrorCode.RateLimited,
      when: "This server's own RFC Editor or Datatracker request queue is too full for any id to start in time.",
      recovery:
        'Wait the retryAfter seconds given in this error, then call iana_get_rfc_status again.',
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'request_limit',
      code: JsonRpcErrorCode.RateLimited,
      when: `An id did not fit within the call's limit of ${DATATRACKER_CALL_REQUESTS} Datatracker requests, a third of this server's per-minute Datatracker pacing, or retries used up the limit before it resolved. Those ids land in failed with this reason; the call itself fails with it only when no id resolved.`,
      recovery: 'Call iana_get_rfc_status again with just the ids that failed with request_limit.',
      retryable: true,
    },
  ],

  async handler(input, ctx) {
    const budget = startCallBudget(ctx, { datatracker: DATATRACKER_CALL_REQUESTS });
    const seen = new Map<string, Requested>();
    const distinct = input.ids.map(classify).filter((requested) => {
      const key = `${requested.kind}:${requested.id.toLowerCase()}`;
      const previous = seen.get(key);
      if (previous) {
        for (const section of requested.sections ?? []) {
          previous.sections ??= new Set();
          previous.sections.add(section);
        }
        return false;
      }
      seen.set(key, requested);
      return true;
    });
    const requests = distinct.slice(input.ids_offset, input.ids_offset + MAX_IDS);
    const end = input.ids_offset + requests.length;
    const deferred_count = Math.max(0, distinct.length - end);
    const continuation = {
      total_ids: distinct.length,
      deferred_ids: distinct.slice(end, end + MAX_IDS).map((requested) => requested.id),
      deferred_count,
      ...(deferred_count > 0
        ? {
            next_ids_offset: end,
            deferred_reason: 'batch_limit' as const,
            deferred_guidance: `Resubmit the same original ids with ids_offset ${end} to resolve the next batch. deferred_ids previews only the next ten; retry failed ids separately.`,
          }
        : {}),
    };
    if (requests.length === 0) {
      ctx.enrich.notice(
        `ids_offset ${input.ids_offset} is at or past the ${distinct.length} distinct ids; omit ids_offset to start over.`,
      );
      return { documents: [], failed: [], ...continuation };
    }

    const admitted = admit(requests);
    const rfcs = requests.flatMap((requested) =>
      requested.kind === 'rfc' && admitted.has(requested) ? [requested.number] : [],
    );
    const membership: Membership =
      rfcs.length > 0 ? getIetfDocService().getRfcSeries(rfcs, budget) : Promise.resolve(new Map());
    membership.catch((error: unknown) => {
      if (ctx.signal.aborted) return;
      ctx.log.warning('Datatracker series membership lookup failed', {
        rfcs,
        error: errorMessage(error),
      });
    });

    const outcomes = await Promise.all(
      requests.map(async (requested) => {
        if (!admitted.has(requested)) {
          return { requested, error: ctx.fail('request_limit', REQUEST_LIMIT_MESSAGE) };
        }
        try {
          return { requested, resolved: await resolve(requested, budget, ctx, membership) };
        } catch (error) {
          return {
            requested,
            error:
              reasonOf(error) === 'request_limit'
                ? ctx.fail('request_limit', REQUEST_LIMIT_MESSAGE)
                : error,
          };
        }
      }),
    );
    ctx.signal.throwIfAborted();

    const documents: RfcDocument[] = [];
    const failed: { error: string; id: string; reason?: string; retryable?: boolean }[] = [];
    const cut: string[] = [];
    const trackingUnavailable: string[] = [];
    const seriesUnavailable: string[] = [];
    for (const outcome of outcomes) {
      if ('resolved' in outcome) {
        documents.push(outcome.resolved.document);
        if (outcome.resolved.trackingUnavailable) trackingUnavailable.push(outcome.requested.id);
        if (outcome.resolved.seriesUnavailable) seriesUnavailable.push(outcome.requested.id);
        continue;
      }
      const reason = reasonOf(outcome.error);
      const retryable = retryableOf(outcome.error);
      const failure = {
        id: outcome.requested.id,
        error: errorMessage(outcome.error),
        ...(reason ? { reason } : {}),
        ...(retryable === undefined ? {} : { retryable }),
      };
      ctx.log.warning('Document status lookup failed', failure);
      failed.push(failure);
      if (reason === 'request_limit') cut.push(failure.id);
    }

    const firstFailure = outcomes.find((outcome) => 'error' in outcome);
    if (documents.length === 0 && firstFailure && 'error' in firstFailure) throw firstFailure.error;
    const notice = [
      cut.length > 0 &&
        `${cut.join(', ')} ${cut.length === 1 ? 'was' : 'were'} not resolved within this call's limit of ${DATATRACKER_CALL_REQUESTS} Datatracker requests; call iana_get_rfc_status again with ${cut.length === 1 ? 'it' : 'them'}.`,
      trackingUnavailable.length > 0 &&
        `Stream and working group were unavailable for ${trackingUnavailable.join(', ')}; status and relations come from the RFC Editor.`,
      seriesUnavailable.length > 0 &&
        `Series membership was unavailable for ${seriesUnavailable.join(', ')}, so is_also is left out; status and relations still answered.`,
      ...requests.flatMap((requested) =>
        [...(requested.sections ?? [])].map(
          (section) =>
            `Section ${section} of ${requested.id} was ignored; this tool returns document-level status.`,
        ),
      ),
    ].filter(Boolean);
    if (notice.length > 0) ctx.enrich.notice(notice.join(' '));
    return { documents, failed, ...continuation };
  },

  format: (result) => {
    const lines = [
      `**Documents:** ${result.documents.length} · **Failed:** ${result.failed.length}`,
      `**Total ids:** ${result.total_ids} · **Deferred count:** ${result.deferred_count}`,
      `**Deferred ids (next-ten preview):** ${list(result.deferred_ids)}`,
    ];
    if (result.next_ids_offset !== undefined)
      lines.push(`**Next ids offset:** ${result.next_ids_offset}`);
    if (result.deferred_reason) lines.push(`**Deferred reason:** ${result.deferred_reason}`);
    if (result.deferred_guidance) lines.push(inline(result.deferred_guidance));
    for (const doc of result.documents) {
      const title = doc.title ? ` · ${inline(doc.title)}` : '';
      lines.push(
        '',
        `### ${inline(doc.id)}${title}`,
        `**Kind:** ${doc.kind} · **Found:** ${doc.found}`,
      );
      if (doc.guidance) lines.push(inline(doc.guidance));
      const { rfc, draft, series } = doc;
      if (rfc) {
        const stream = rfc.stream ? ` · **Stream:** ${inline(rfc.stream)}` : '';
        const group = rfc.group ? ` · **Group:** ${groupText(rfc.group)}` : '';
        const pages = rfc.page_count !== undefined ? ` · **Pages:** ${rfc.page_count}` : '';
        lines.push(
          `**Status:** ${inline(rfc.status)} · **As published:** ${inline(rfc.published_status)}${stream}${group}`,
          `**Published:** ${inline(rfc.published)}${pages} · **DOI:** ${inline(rfc.doi)}`,
          `**Authors:** ${list(rfc.authors, '; ')}`,
          `**Obsoletes:** ${list(rfc.obsoletes)} · **Obsoleted by:** ${list(rfc.obsoleted_by)}`,
          `**Updates:** ${list(rfc.updates)} · **Updated by:** ${list(rfc.updated_by)}`,
        );
        if (rfc.is_also) lines.push(`**Is also:** ${list(rfc.is_also)}`);
        if (rfc.draft_name) lines.push(`**Draft:** ${inline(rfc.draft_name)}`);
        if (rfc.errata_url) lines.push(`**Errata:** ${url(rfc.errata_url)}`);
        lines.push(
          `**RFC Editor:** ${url(rfc.url)} · **Datatracker:** ${url(rfc.datatracker_url)}`,
        );
      }
      if (draft) {
        const requested = draft.requested_revision
          ? ` (requested -${inline(draft.requested_revision)})`
          : '';
        const facts = [
          draft.iesg_state && `**IESG state:** ${inline(draft.iesg_state)}`,
          draft.rfceditor_state && `**RFC Editor state:** ${inline(draft.rfceditor_state)}`,
          draft.stream && `**Stream:** ${inline(draft.stream)}`,
          draft.group && `**Group:** ${groupText(draft.group)}`,
          draft.intended_std_level && `**Intended status:** ${inline(draft.intended_std_level)}`,
        ].filter(Boolean);
        const expires = draft.expires ? ` · **Expires:** ${inline(draft.expires)}` : '';
        lines.push(
          `**State:** ${inline(draft.state)} · **Revision:** ${inline(draft.rev)}${requested}`,
        );
        if (facts.length > 0) lines.push(facts.join(' · '));
        lines.push(`**Last updated:** ${inline(draft.last_updated)}${expires}`);
        if (draft.became_rfc) lines.push(`**Became:** ${inline(draft.became_rfc)}`);
        lines.push(
          `**Replaces:** ${list(draft.replaces)} · **Replaced by:** ${list(draft.replaced_by)}`,
          `**Datatracker:** ${url(draft.datatracker_url)}`,
        );
      }
      if (series) {
        lines.push(
          `**Members:** ${list(series.members)}`,
          `**Datatracker:** ${url(series.datatracker_url)}`,
        );
      }
    }
    if (result.failed.length > 0) {
      lines.push('', '### Failed');
      for (const failure of result.failed) {
        const facts = [
          failure.reason && inline(failure.reason),
          failure.retryable !== undefined && `retryable: ${failure.retryable}`,
        ].filter(Boolean);
        const tail = facts.length > 0 ? ` (${facts.join(', ')})` : '';
        lines.push(`- ${inline(failure.id)}: ${inline(failure.error)}${tail}`);
      }
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
