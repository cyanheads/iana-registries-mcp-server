/**
 * @fileoverview Split scalar document lists and resolve citation aliases locally.
 * @module mcp-server/tools/shared/document-citation
 */

/** Per-item limit after URL query and fragment removal. */
export const MAX_ID_LENGTH = 200;

const NUMERIC = /^\d+(?:\.\d+)*$/;
const LOCATOR_START = /^(?:sections?\b|appendix\b|§)/i;
const SUFFIX_START = /^(?:\(\s*)?(?:sections?\b|appendix\b|§)/i;

/** Strip the URL tail before checking length, retaining citation punctuation and locators. */
function withoutUrlTail(item: string): string {
  const tail = item.search(/[?#]/);
  if (tail < 1 || item.lastIndexOf('/', tail) === -1) return item;
  const base = item.slice(0, tail);
  const close = base.includes('[') ? item.lastIndexOf(']') : -1;
  // Only whitespace can end a URL before a locator. The query itself can contain § or commas.
  const space = item.slice(tail).search(/\s/);
  if (close > tail && (space < 0 || close < tail + space)) return base + item.slice(close);
  if (space < 0) return base;
  const suffix = item.slice(tail + space);
  if (SUFFIX_START.test(suffix.trimStart())) return base + suffix;
  return close > tail ? base + item.slice(close) : base;
}

/** The candidate id has not passed the length check yet. */
function isDocument(id: string): boolean {
  if (!id || id.length > MAX_ID_LENGTH) return false;
  const request = classify(id);
  return request.kind !== 'unsupported' && !request.locators;
}

/**
 * A comma separates documents except before a trailing locator or within a
 * plural Sections list. Look ahead to distinguish "RFC 1, Sections 2, 3"
 * from "RFC 1, Sections 2, 3 of RFC 4". Join each numeric run only once.
 */
function appendGroup(items: string[], parts: string[]) {
  const first = items.length;
  for (let i = 0; i < parts.length; i++) {
    const start = i;
    let part = parts[i] ?? '';
    const previous = items.at(-1);
    let suffix =
      items.length > first &&
      previous !== undefined &&
      SUFFIX_START.test(part) &&
      !/\bof\s+/i.test(part) &&
      isDocument(previous);
    const plural = /(?:^|[\s(])sections\s+\d+(?:\.\d+)*$/i.exec(part);
    if (plural) {
      const prefix = part.slice(0, plural.index + (part[plural.index] === '(' ? 1 : 0)).trimEnd();
      let last = i;
      while (NUMERIC.test(parts[last + 1] ?? '')) last++;
      const next = parts[last + 1] ?? '';
      if (!prefix && /^\d+(?:\.\d+)*\s+of\s+/i.test(next)) {
        suffix = false;
        i = last + 1;
      } else if (prefix.endsWith('(')) {
        // A missing ')' invalidates the citation without turning its sections into RFCs.
        if (suffix || isDocument(prefix.slice(0, -1).trimEnd())) {
          i = /^\d+(?:\.\d+)*\s*\)$/.test(next) ? last + 1 : last;
        }
      } else if (suffix || isDocument(prefix)) i = last;
      if (i > start) part = parts.slice(start, i + 1).join(', ');
    }
    if (suffix) {
      items[items.length - 1] = `${previous}, ${part}`;
    } else {
      items.push(part);
    }
  }
}

function scalarIds(text: string): string[] {
  const items: string[] = [];
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i <= text.length; i++) {
    const char = text[i];
    if (char === '[') depth++;
    else if (char === ']' && depth > 0) depth--;
    if (
      i !== text.length &&
      (depth > 0 || (char !== ',' && char !== ';' && char !== '\n' && char !== '\r'))
    )
      continue;
    parts.push(withoutUrlTail(text.slice(start, i).trim()));
    if (char !== ',') {
      appendGroup(items, parts);
      parts.length = 0;
    }
    start = i + 1;
  }
  return items.filter(Boolean);
}

/** Only scalar lists split. Validate every normalized item before selecting the page. */
export function splitIds(value: unknown): unknown {
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text.startsWith('[')) return scalarIds(text);
    try {
      value = JSON.parse(text);
    } catch {
      // A bracketed citation is not a JSON array.
      return scalarIds(text);
    }
  }
  if (!Array.isArray(value)) return value;
  return value
    .map((item: unknown) => (typeof item === 'string' ? withoutUrlTail(item.trim()) : item))
    .filter((item: unknown) => item !== '');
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

/** An RFC DOI, bare, prefixed by `doi:`, or on doi.org or dx.doi.org. */
const RFC_DOI = /^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)?10\.17487\/rfc0*([1-9]\d{0,4})$/i;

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

/** A canonical document request and its distinct ignored locators. */
export type Requested = (
  | { id: string; kind: 'rfc'; number: number }
  | { id: string; kind: 'draft'; name: string }
  | { id: string; kind: 'series'; name: string }
  | { guidance: string; id: string; kind: 'unsupported' }
) & { locators?: Set<string> };

function unbracket(text: string): string {
  return text.startsWith('[') && text.endsWith(']') ? text.slice(1, -1).trim() : text;
}

/** Keep Section A.1 distinct from Appendix A.1, even across aliases of one document. */
function parseLocators(text: string): Set<string> | undefined {
  if (text.startsWith('(') && text.endsWith(')')) text = text.slice(1, -1).trim();
  const plural = /^sections\s+(.+)$/i.exec(text)?.[1];
  if (plural) {
    const numbers = plural.split(',').map((number) => number.trim());
    if (numbers.every((number) => NUMERIC.test(number)))
      return new Set(numbers.map((number) => `Section ${number}`));
    return;
  }
  const section = /^(?:section\s+|§\s*)((?:\d+|[a-z](?=\.))(?:\.(?:\d+|[a-z]))*)$/i.exec(text)?.[1];
  if (section) return new Set([`Section ${section.toUpperCase()}`]);
  const appendix = /^appendix\s+([a-z](?:\.\d+)*)$/i.exec(text)?.[1];
  if (appendix) return new Set([`Appendix ${appendix.toUpperCase()}`]);
  return;
}

/** Read either a bracketed citation or a bracketed id, never nested brackets. */
export function classify(raw: string): Requested {
  const text = unbracket(raw);
  let citation = text;
  let locators: Set<string> | undefined;
  if (LOCATOR_START.test(text)) {
    const of = /\sof\s+/i.exec(text);
    if (of) {
      locators = parseLocators(text.slice(0, of.index).trimEnd());
      if (locators) citation = text.slice(of.index + of[0].length);
    }
  } else {
    const suffix = /(?:,\s*|\s|(?=[(§]))((?:\(|sections?\b|appendix\b|§).*)$/i.exec(text);
    if (suffix?.[1]) {
      locators = parseLocators(suffix[1].replace(/^\(rfc\)\s*(?=§)/i, ''));
      if (locators) citation = text.slice(0, suffix.index).trim();
    }
  }
  if (text === raw) citation = unbracket(citation);
  const metadata = locators ? { locators } : {};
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
