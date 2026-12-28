/**
 * @fileoverview IETF document status from two keyless sources: the RFC Editor's
 * per-RFC JSON (current and as-published status, relations, errata, authors)
 * and the IETF Datatracker — `doc.json` for stream, group, and draft state, and
 * the REST API's `relateddocument` table for replaces, replaced-by, and
 * became-RFC edges and for the `contains` edges that tie a BCP, STD, or FYI
 * series to its member RFCs. Only the complete RFC obsolescence graph is cached.
 * Every page uses the caller's budget. Datatracker answers an unrecognized query
 * parameter with the unfiltered table, so its query strings are built only
 * from {@link DATATRACKER_QUERY_KEYS}. Author emails and affiliations, the
 * responsible AD, and the shepherd are never parsed.
 * @module services/ietf/ietf-doc-service
 */

import { z } from '@cyanheads/mcp-ts-core';
import { scrubEmails } from '../registry/personal-data.js';
import type { CallBudget } from '../upstream/call-budget.js';
import { type UpstreamClient, upstreamUnreadable } from '../upstream/upstream-client.js';
import { currentSuccessors, type SuccessorGraph } from './rfc-successors.js';
import type {
  DatatrackerGroup,
  DraftLookup,
  DraftRecord,
  DraftRelations,
  RfcRecord,
  RfcTracking,
} from './types.js';

export const RFC_EDITOR_ORIGIN = 'https://www.rfc-editor.org';
export const DATATRACKER_ORIGIN = 'https://datatracker.ietf.org';

/** Decoded-body ceiling for one RFC Editor JSON record. */
export const RFC_JSON_MAX_BYTES = 256 * 1024;
/** Decoded-body ceiling for one Datatracker `doc.json` or `relateddocument` page. */
export const DATATRACKER_MAX_BYTES = 1024 * 1024;

/**
 * The only query keys sent to the Datatracker REST API, each verified to narrow
 * the result. An unknown key is ignored upstream, which returns the whole table.
 */
export const DATATRACKER_QUERY_KEYS = [
  'format',
  'limit',
  'source__name',
  'target__name',
  'target__name__in',
  'relationship',
  'relationship__in',
  'offset',
] as const;

/** A `relateddocument` query: allow-listed keys only. */
export type DatatrackerQuery = Partial<Record<(typeof DATATRACKER_QUERY_KEYS)[number], string>>;

/** The RFC Editor JSON record of RFC `number` (no zero padding; a padded number answers 302). */
export function rfcJsonUrl(number: number): string {
  return `${RFC_EDITOR_ORIGIN}/rfc/rfc${number}.json`;
}

/** The RFC Editor HTML page of RFC `number`. */
export function rfcPageUrl(number: number): string {
  return `${RFC_EDITOR_ORIGIN}/rfc/rfc${number}.html`;
}

/**
 * The two-digit revision suffix of a draft name (`-07` → "07"), or `undefined`.
 * Datatracker answers a suffixed name 404, so {@link IetfDocService.findDraft}
 * reads the name again without it.
 */
export function revisionSuffix(name: string): string | undefined {
  return /-(\d{2})$/.exec(name)?.[1];
}

/** The Datatracker page of a document (`rfcN` or a draft name without revision). */
export function datatrackerPageUrl(name: string): string {
  return `${DATATRACKER_ORIGIN}/doc/${encodeURIComponent(name)}/`;
}

/** Build an allow-listed `relateddocument` URL, defaulting to `format=json` and `limit=100`. */
export function relatedDocumentsUrl(filters: DatatrackerQuery): string {
  const params: DatatrackerQuery = { format: 'json', limit: '100', ...filters };
  const query = new URLSearchParams();
  for (const key of DATATRACKER_QUERY_KEYS) {
    const value = params[key];
    if (value !== undefined) query.set(key, value);
  }
  return `${DATATRACKER_ORIGIN}/api/v1/doc/relateddocument/?${query}`;
}

const RfcJsonSchema = z.object({
  doc_id: z.string(),
  title: z.string().nullish(),
  authors: z.array(z.string()).nullish(),
  page_count: z.union([z.string(), z.number()]).nullish(),
  pub_status: z.string(),
  status: z.string(),
  pub_date: z.string(),
  obsoletes: z.array(z.string()).nullish(),
  obsoleted_by: z.array(z.string()).nullish(),
  updates: z.array(z.string()).nullish(),
  updated_by: z.array(z.string()).nullish(),
  doi: z.string(),
  errata_url: z.string().nullish(),
  draft: z.string().nullish(),
});

const GroupJsonSchema = z.object({ acronym: z.string(), name: z.string(), type: z.string() });

/** `doc.json` fields this server reads; `authors`, `ad`, and `shepherd` are not among them. */
const DocJsonSchema = z.object({
  name: z.string(),
  title: z.string().nullish(),
  rev: z.string().nullish(),
  time: z.string().nullish(),
  state: z.string().nullish(),
  iesg_state: z.string().nullish(),
  rfceditor_state: z.string().nullish(),
  stream: z.string().nullish(),
  group: GroupJsonSchema.nullish(),
  intended_std_level: z.string().nullish(),
  expires: z.string().nullish(),
});
type DocJson = z.infer<typeof DocJsonSchema>;

/** A `relateddocument` page; `meta.next` is the page after it, `null` on the last one. */
const RelatedJsonSchema = z.object({
  meta: z.object({ next: z.string().nullable() }),
  objects: z.array(z.object({ relationship: z.string(), source: z.string(), target: z.string() })),
});

const OBS_LIMIT = 1000;
const OBS_TTL_MS = 24 * 60 * 60 * 1000;
const RfcPath = z.string().regex(/^\/api\/v1\/doc\/document\/rfc[1-9]\d{0,4}\/$/);
const ObsolescencePage = z.object({
  meta: RelatedJsonSchema.shape.meta.extend({
    limit: z.literal(OBS_LIMIT),
    offset: z.int().nonnegative(),
    total_count: z.int().positive(),
  }),
  objects: z.array(
    z.object({
      relationship: z.literal('/api/v1/name/docrelationshipname/obs/'),
      source: RfcPath,
      target: RfcPath,
    }),
  ),
});

/** Check the supplied pointer but never use it as a fetch target. */
function expectedNext(next: string | null, offset: number, total: number) {
  if (offset === total) return next === null;
  const actual = next && URL.parse(next, DATATRACKER_ORIGIN);
  if (!actual) return false;
  const expected = new URL(obsUrl(offset));
  actual.searchParams.sort();
  expected.searchParams.sort();
  return actual.href === expected.href;
}

function obsUrl(offset: number) {
  return relatedDocumentsUrl({
    relationship: 'obs',
    limit: String(OBS_LIMIT),
    ...(offset ? { offset: String(offset) } : {}),
  });
}

/** Parses a JSON body against `schema`; malformed or mis-shaped JSON is unreadable (and retried). */
function parseJson<T>(body: string, schema: z.ZodType<T>, url: string): T {
  const host = new URL(url).hostname;
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    throw upstreamUnreadable(
      `${host} sent malformed JSON for ${url}.`,
      { host, url },
      { cause: error },
    );
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? issue.path.join('.') : 'the root';
    throw upstreamUnreadable(
      `${host} sent JSON of an unexpected shape for ${url} (${where}: ${issue?.message ?? 'invalid'}).`,
      { host, url },
    );
  }
  return parsed.data;
}

/** A value worth keeping: a non-empty string. */
function present(value: string | null | undefined): string | undefined {
  return value ? value : undefined;
}

/** "RFC7230" → "RFC 7230"; any other id verbatim. */
function relationId(id: string): string {
  const match = /^rfc0*([1-9]\d*)$/i.exec(id.trim());
  return match ? `RFC ${match[1]}` : id;
}

/** "bcp14" → "BCP 14", the form the RFC Editor writes a series in; any other name verbatim. */
function seriesId(name: string): string {
  const match = /^(?:bcp|std|fyi)0*([1-9]\d*)$/i.exec(name);
  return match ? `${name.slice(0, 3).toUpperCase()} ${match[1]}` : name;
}

/** Orders ids by their numbers: "RFC 919" before "RFC 1112", "BCP 47" before "STD 97". */
const byNumber = new Intl.Collator('en', { numeric: true }).compare;

/** The last path segment of a Datatracker API URI: a document name or a relationship slug. */
function lastSegment(uri: string): string {
  return uri.split('/').filter(Boolean).at(-1) ?? '';
}

function toGroup(group: DocJson['group']): DatatrackerGroup | undefined {
  return group ? { ...group, name: scrubEmails(group.name) } : undefined;
}

function toRfcRecord(json: z.infer<typeof RfcJsonSchema>, number: number): RfcRecord {
  const pageCount = Number(json.page_count);
  const title = present(json.title);
  const errataUrl = present(json.errata_url);
  const draftName = present(json.draft);
  return {
    number,
    ...(title ? { title: scrubEmails(title) } : {}),
    authors: (json.authors ?? []).map(scrubEmails),
    ...(Number.isInteger(pageCount) && pageCount > 0 ? { pageCount } : {}),
    status: json.status,
    publishedStatus: json.pub_status,
    published: json.pub_date,
    obsoletes: (json.obsoletes ?? []).map(relationId),
    obsoletedBy: (json.obsoleted_by ?? []).map(relationId),
    updates: (json.updates ?? []).map(relationId),
    updatedBy: (json.updated_by ?? []).map(relationId),
    doi: json.doi,
    ...(errataUrl ? { errataUrl } : {}),
    ...(draftName ? { draftName } : {}),
  };
}

function toDraftRecord(doc: DocJson, url: string): DraftRecord {
  const { rev, state, time } = doc;
  if (!rev || !state || !time) {
    throw upstreamUnreadable(
      `Datatracker's record for ${doc.name} lacks its revision, state, or time.`,
      {
        host: new URL(url).hostname,
        url,
      },
    );
  }
  const title = present(doc.title);
  const group = toGroup(doc.group);
  const iesgState = present(doc.iesg_state);
  const rfceditorState = present(doc.rfceditor_state);
  const stream = present(doc.stream);
  const intendedStdLevel = present(doc.intended_std_level);
  const expires = present(doc.expires);
  return {
    name: doc.name,
    rev,
    state,
    lastUpdated: time,
    ...(title ? { title: scrubEmails(title) } : {}),
    ...(group ? { group } : {}),
    ...(iesgState ? { iesgState } : {}),
    ...(rfceditorState ? { rfceditorState } : {}),
    ...(stream ? { stream } : {}),
    ...(intendedStdLevel ? { intendedStdLevel } : {}),
    ...(expires ? { expires } : {}),
  };
}

/** Constructor options. Every seam a test needs is here, never in env vars. */
export interface IetfDocServiceOptions {
  client: UpstreamClient;
}

/** RFC and Internet-Draft status reads against the RFC Editor and Datatracker. */
export class IetfDocService {
  readonly #client: UpstreamClient;
  #snapshot: { graph: SuccessorGraph; expiresAtMs: number } | undefined;

  constructor(options: IetfDocServiceOptions) {
    this.#client = options.client;
  }

  /** The RFC Editor record of RFC `number`; `undefined` when it answers 404 (never issued or not yet published). */
  getRfc(number: number, budget: CallBudget): Promise<RfcRecord | undefined> {
    const url = rfcJsonUrl(number);
    return this.#client.request(url, {
      budget,
      profile: 'small',
      operation: 'IetfDocService.getRfc',
      accept: [200, 404],
      expect: 'json',
      maxBytes: RFC_JSON_MAX_BYTES,
      parse: (response) =>
        response.status === 200
          ? toRfcRecord(parseJson(response.body, RfcJsonSchema, url), number)
          : undefined,
    });
  }

  /** Datatracker's stream and group for RFC `number`; `undefined` when Datatracker answers 404. */
  async getRfcTracking(number: number, budget: CallBudget): Promise<RfcTracking | undefined> {
    const doc = await this.#getDoc(`rfc${number}`, budget, 'IetfDocService.getRfcTracking');
    if (!doc) return;
    const stream = present(doc.json.stream);
    const group = toGroup(doc.json.group);
    return { ...(stream ? { stream } : {}), ...(group ? { group } : {}) };
  }

  /**
   * The draft named `name`. Datatracker does not resolve a name with a revision
   * suffix, so a 404 on a name ending in `-NN` is retried once without it.
   * `undefined` when neither form exists.
   */
  async findDraft(name: string, budget: CallBudget): Promise<DraftLookup | undefined> {
    const doc = await this.#getDoc(name, budget, 'IetfDocService.findDraft');
    if (doc) return { draft: toDraftRecord(doc.json, doc.url) };
    const revision = revisionSuffix(name);
    if (!revision) return;
    const base = await this.#getDoc(name.slice(0, -3), budget, 'IetfDocService.findDraft');
    return base && { draft: toDraftRecord(base.json, base.url), requestedRevision: revision };
  }

  /** The `replaces` / `became_rfc` edges out of `name` and the `replaces` edges into it. */
  async getDraftRelations(name: string, budget: CallBudget): Promise<DraftRelations> {
    const operation = 'IetfDocService.getDraftRelations';
    const [outgoing, incoming] = await Promise.all([
      this.#related(
        { source__name: name, relationship__in: 'replaces,became_rfc' },
        budget,
        operation,
      ),
      this.#related({ target__name: name, relationship: 'replaces' }, budget, operation),
    ]);
    const from = outgoing.filter((edge) => edge.source === name);
    const becameRfc = from.find((edge) => edge.relationship === 'became_rfc')?.target;
    return {
      replaces: from.filter((edge) => edge.relationship === 'replaces').map((edge) => edge.target),
      replacedBy: incoming
        .filter((edge) => edge.target === name && edge.relationship === 'replaces')
        .map((edge) => edge.source),
      ...(becameRfc ? { becameRfc: relationId(becameRfc) } : {}),
    };
  }

  /**
   * The series ("BCP 14") each of RFCs `numbers` belongs to, from one read of
   * the `contains` edges into all of them. An RFC in no series is absent from
   * the map.
   */
  async getRfcSeries(
    numbers: readonly number[],
    budget: CallBudget,
  ): Promise<Map<number, string[]>> {
    const byName = new Map(numbers.map((number) => [`rfc${number}`, number]));
    const edges = await this.#related(
      { target__name__in: [...byName.keys()].join(','), relationship: 'contains' },
      budget,
      'IetfDocService.getRfcSeries',
    );
    const series = new Map<number, string[]>();
    for (const { relationship, source, target } of edges) {
      const number = byName.get(target);
      if (relationship !== 'contains' || number === undefined) continue;
      series.set(number, [...(series.get(number) ?? []), seriesId(source)].sort(byNumber));
    }
    return series;
  }

  /**
   * Share only completed snapshots. Each cold read keeps its own caller's signal,
   * deadline and request allowance, even when two callers arrive together.
   */
  async getCurrentSuccessors(direct: ReadonlyMap<string, readonly string[]>, budget: CallBudget) {
    budget.signal.throwIfAborted();
    const cached = this.#snapshot;
    const graph =
      cached && cached.expiresAtMs > Date.now()
        ? cached.graph
        : await this.#loadObsolescence(budget);
    budget.signal.throwIfAborted();
    const result = currentSuccessors(graph, direct);
    const incomplete = Array.from(direct).some(([id, edges]) => edges.length && !result.has(id));
    if (incomplete) {
      if (this.#snapshot?.graph === graph) this.#snapshot = undefined;
    } else if (this.#snapshot === cached && graph !== cached?.graph) {
      this.#snapshot = { graph, expiresAtMs: Date.now() + OBS_TTL_MS };
    }
    return result;
  }

  async #loadObsolescence(budget: CallBudget): Promise<SuccessorGraph> {
    const graph = new Map<string, Set<string>>();
    let total: number | undefined;
    for (let offset = 0; ; offset += OBS_LIMIT) {
      const url = obsUrl(offset);
      const { meta, objects } = await this.#client.request(url, {
        budget,
        profile: 'small',
        operation: 'IetfDocService.getCurrentSuccessors',
        accept: [200],
        expect: 'json',
        maxBytes: DATATRACKER_MAX_BYTES,
        parse: (response) => parseJson(response.body, ObsolescencePage, url),
      });
      total ??= meta.total_count;
      if (
        meta.offset !== offset ||
        meta.total_count !== total ||
        objects.length !== Math.min(OBS_LIMIT, total - offset) ||
        !expectedNext(meta.next, offset + objects.length, total)
      ) {
        throw upstreamUnreadable('Datatracker sent inconsistent RFC obsolescence pages.', { url });
      }
      for (const { target, source } of objects) {
        const id = relationId(lastSegment(target));
        const successor = relationId(lastSegment(source));
        const successors = graph.get(id) ?? new Set<string>();
        if (successors.has(successor)) {
          throw upstreamUnreadable('Datatracker repeated an RFC obsolescence edge.', { url });
        }
        successors.add(successor);
        graph.set(id, successors);
      }
      if (meta.next === null) return graph;
    }
  }

  /** The member RFCs of series `name` ("bcp14") as "RFC N", in ascending order; empty when it has none. */
  async getSeriesMembers(name: string, budget: CallBudget): Promise<string[]> {
    const edges = await this.#related(
      { source__name: name, relationship: 'contains' },
      budget,
      'IetfDocService.getSeriesMembers',
    );
    return edges
      .filter((edge) => edge.relationship === 'contains' && edge.source === name)
      .map((edge) => relationId(edge.target))
      .sort(byNumber);
  }

  #getDoc(
    name: string,
    budget: CallBudget,
    operation: string,
  ): Promise<{ json: DocJson; url: string } | undefined> {
    const url = `${DATATRACKER_ORIGIN}/doc/${encodeURIComponent(name)}/doc.json`;
    return this.#client.request(url, {
      budget,
      profile: 'small',
      operation,
      accept: [200, 404],
      expect: 'json',
      maxBytes: DATATRACKER_MAX_BYTES,
      parse: (response) =>
        response.status === 200
          ? { json: parseJson(response.body, DocJsonSchema, url), url }
          : undefined,
    });
  }

  /**
   * The edges of one `relateddocument` query as `{ relationship, source, target }`
   * names, logged under the caller's `operation`. A page with more after it is
   * unreadable: its edges alone would read as a short list.
   */
  #related(
    filters: DatatrackerQuery,
    budget: CallBudget,
    operation: string,
  ): Promise<{ relationship: string; source: string; target: string }[]> {
    const url = relatedDocumentsUrl(filters);
    return this.#client.request(url, {
      budget,
      profile: 'small',
      operation,
      accept: [200],
      expect: 'json',
      maxBytes: DATATRACKER_MAX_BYTES,
      parse: (response) => {
        const page = parseJson(response.body, RelatedJsonSchema, url);
        if (page.meta.next !== null) {
          const host = new URL(url).hostname;
          throw upstreamUnreadable(
            `${host} sent a page of ${url} with more pages after it; one page alone would drop edges.`,
            { host, url },
          );
        }
        return page.objects.map((edge) => ({
          relationship: lastSegment(edge.relationship),
          source: lastSegment(edge.source),
          target: lastSegment(edge.target),
        }));
      },
    });
  }
}

let _service: IetfDocService | undefined;

/** Constructs the process-wide service. Called from `createApp({ setup })`. */
export function initIetfDocService(options: IetfDocServiceOptions): IetfDocService {
  _service = new IetfDocService(options);
  return _service;
}

/** The process-wide service. */
export function getIetfDocService(): IetfDocService {
  if (!_service)
    throw new Error('IetfDocService not initialized — call initIetfDocService() in setup()');
  return _service;
}
