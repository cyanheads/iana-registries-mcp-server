/**
 * @fileoverview Reads media type registration templates
 * (`https://www.iana.org/assignments/media-types/<type>/<subtype>`, plain text)
 * and keeps only the three statements `template-statements.ts` extracts. For a
 * registered type with no template, IANA answers 200 with the bare sentence
 * {@link NO_TEMPLATE_PAGE}; that read is `available: false`, never a template
 * with no statements. A template is best-effort context for a registry answer
 * that is already complete, so every failure but the caller's cancellation (404,
 * a wrong content type, a body over 256 KiB, an upstream failure, a spent budget,
 * a full pacer queue) returns `fetched: false` instead of failing the call.
 * Successful reads, the no-template page included, are cached in an LRU of 256
 * entries for 24 h, without revalidation.
 * @module services/media-template/media-template-reader
 */

import { BoundedCache, logger, withExtra } from '@cyanheads/mcp-ts-core/utils';
import type { CallBudget } from '../upstream/call-budget.js';
import type { UpstreamClient } from '../upstream/upstream-client.js';
import { extractTemplateStatements, type TemplateStatements } from './template-statements.js';

/** Templates held at once. */
export const TEMPLATE_CACHE_MAX_ENTRIES = 256;
/** How long a read template is served from cache. */
export const TEMPLATE_TTL_MS = 24 * 3_600_000;
/** Decoded-body ceiling for one template. */
export const TEMPLATE_MAX_BYTES = 256 * 1024;

/** The whole body, once trimmed, that IANA serves at the template URL of a type with no registration template. */
const NO_TEMPLATE_PAGE = 'No registration template available.';

/** What a 200 at a template URL held: a template's statements, or the no-template page. */
type TemplatePage = ({ available: true } & TemplateStatements) | { available: false };

/** A template read: what the page held, or `fetched: false` when it could not be read. */
export type MediaTemplate = ({ fetched: true } & TemplatePage) | { fetched: false };

/** Constructor options. Every seam a test needs is here, never in env vars. */
export interface MediaTemplateReaderOptions {
  client: UpstreamClient;
  /** LRU size. Default {@link TEMPLATE_CACHE_MAX_ENTRIES}. */
  maxEntries?: number;
  /** Clock driving the TTL. Default `Date.now`. */
  now?: () => number;
  /** Cache lifetime. Default {@link TEMPLATE_TTL_MS}. */
  ttlMs?: number;
}

/** The page a 200 body is: the no-template sentence alone, after trimming, or a template. */
function readPage(body: string): TemplatePage {
  return body.trim() === NO_TEMPLATE_PAGE
    ? { available: false }
    : { available: true, ...extractTemplateStatements(body) };
}

/** Cached, best-effort reads of media type registration templates. */
export class MediaTemplateReader {
  readonly #client: UpstreamClient;
  readonly #cache: BoundedCache<TemplatePage>;

  constructor(options: MediaTemplateReaderOptions) {
    this.#client = options.client;
    const maxEntries = options.maxEntries ?? TEMPLATE_CACHE_MAX_ENTRIES;
    this.#cache = new BoundedCache({
      name: 'iana-media-templates',
      maxEntries,
      // Allow two bytes per character in a full template plus room for the URL and bookkeeping.
      maxBytes: maxEntries * (2 * TEMPLATE_MAX_BYTES + 4096),
      now: options.now ?? Date.now,
      ttlMs: options.ttlMs ?? TEMPLATE_TTL_MS,
    });
  }

  /**
   * The template at `url`, inside the caller's budget: its statements, or
   * `available: false` for IANA's no-template page. Rejects only when the
   * caller's signal aborted; every other failure resolves as `{ fetched: false }`
   * with a warning log.
   */
  async read(url: string, budget: CallBudget): Promise<MediaTemplate> {
    const cached = this.#cache.get(url);
    if (cached) return { fetched: true, ...cached };

    let page: TemplatePage | undefined;
    try {
      page = await this.#client.request(url, {
        budget,
        profile: 'small',
        operation: 'MediaTemplateReader.read',
        accept: [200, 404],
        expect: 'text',
        maxBytes: TEMPLATE_MAX_BYTES,
        parse: (response) => (response.status === 200 ? readPage(response.body) : undefined),
      });
    } catch (error) {
      if (budget.signal.aborted) throw error;
      logger.warning(
        'Media type template could not be read',
        withExtra(budget.context, {
          url,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return { fetched: false };
    }
    if (!page) {
      logger.warning('Media type template answered 404', withExtra(budget.context, { url }));
      return { fetched: false };
    }

    this.#cache.set(url, page);
    return { fetched: true, ...page };
  }
}

let _reader: MediaTemplateReader | undefined;

/** Constructs the process-wide reader. Called from `createApp({ setup })`. */
export function initMediaTemplateReader(options: MediaTemplateReaderOptions): MediaTemplateReader {
  _reader = new MediaTemplateReader(options);
  return _reader;
}

/** The process-wide reader. */
export function getMediaTemplateReader(): MediaTemplateReader {
  if (!_reader)
    throw new Error(
      'MediaTemplateReader not initialized — call initMediaTemplateReader() in setup()',
    );
  return _reader;
}
