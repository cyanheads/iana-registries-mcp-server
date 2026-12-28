/**
 * @fileoverview Parses one IANA registry XML file into the generic model:
 * registry and sub-registry tables, records keyed by element name, notes,
 * registration ranges, descriptions, file pointers, and normalized references.
 * Mixed content keeps paragraph boundaries and literal artwork; person data (`<people>`, `<expert>`, `<assignee>`,
 * `<contact>`, person xrefs at any depth) is dropped by structure and never
 * parsed into the model.
 * @module services/registry/xml-registry-parser
 */

import { XMLParser } from 'fast-xml-parser';
import { upstreamUnreadable } from '../upstream/upstream-client.js';
import { scrubEmails } from './personal-data.js';
import { normalizeForSearch, toSearchText } from './search-text.js';
import type {
  Reference,
  RegistrationRange,
  RegistryFile,
  RegistryNote,
  RegistryRecord,
  RegistryTable,
  XmlRegistry,
} from './types.js';
import { hasClosedRegistryDocument } from './xml-document-closure.js';

/** A `preserveOrder` node: `{ tag: children, ':@': attributes }` or `{ '#text': text }`. */
type XNode = Record<string, unknown>;

const ATTRS = ':@';
const TEXT = '#text';

const ASSIGNMENTS = 'https://www.iana.org/assignments/';

/** Elements that hold person data; skipped wherever they appear. */
const DROPPED = new Set(['people', 'person', 'expert', 'assignee', 'contact']);

/** Block-level mixed-content elements, rendered on their own lines. */
const BLOCKS = new Set(['list', 'li']);
const LINE_BREAK = Symbol('line break');

/**
 * `htmlEntities` turns on numeric character references (`&#233;` → `é`); the five
 * XML entities decode either way, and `&amp;#233;` still reads as the literal
 * `&#233;`. `processEntities` would also expand any entity a DOCTYPE declares,
 * so a body holding `<!DOCTYPE` anywhere is rejected before it reaches the parser.
 */
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  preserveOrder: true,
  processEntities: true,
  htmlEntities: true,
  trimValues: false,
  parseTagValue: false,
  parseAttributeValue: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
});

function tagOf(node: XNode): string | undefined {
  for (const key of Object.keys(node)) if (key !== ATTRS) return key;
  return;
}

function childrenOf(node: XNode, tag: string): XNode[] {
  const children = node[tag];
  return Array.isArray(children) ? (children as XNode[]) : [];
}

function attrsOf(node: XNode): Record<string, string> {
  const attrs = node[ATTRS];
  if (!attrs || typeof attrs !== 'object') return {};
  return Object.fromEntries(
    Object.entries(attrs as Record<string, unknown>).map(([key, value]) => [key, String(value)]),
  );
}

/** Trims every line, collapses inner whitespace, drops blank lines. */
function cleanText(raw: string): string {
  return raw
    .split('\n')
    .map((line) => line.replace(/[^\S\n]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

interface Citation {
  label: string;
  ref: Reference;
  style: string | undefined;
}

/** Prose fragments, independent citations, note anchors, artwork, and paragraph boundaries. */
type TextPiece =
  | string
  | { citation: Citation }
  | { anchor: string }
  | { literal: string }
  | typeof LINE_BREAK
  | null;

interface TextContext {
  fieldReferences?: Reference[];
  registryTarget?: (id: string) => void;
}

function collect(nodes: readonly XNode[], out: TextPiece[], context?: TextContext): void {
  for (const node of nodes) {
    const tag = tagOf(node);
    if (tag === undefined || DROPPED.has(tag)) continue;
    if (tag === TEXT) {
      out.push(String(node[TEXT]));
      continue;
    }
    if (tag === 'xref') {
      const label = flatten(childrenOf(node, tag));
      const attrs = attrsOf(node);
      const ref = parseReference(attrs, label);
      if (!ref) continue;
      if (ref.type === 'registry' && ref.url) context?.registryTarget?.(ref.id);
      if (ref.type === 'note') {
        if (context?.fieldReferences && (!label || label === ref.id)) out.push({ anchor: ref.id });
        else out.push(label || ref.id);
      } else {
        context?.fieldReferences?.push(ref);
        out.push({ citation: { ref, label, style: attrs['label-format'] } });
      }
      continue;
    }
    if (tag === 'br') {
      out.push(LINE_BREAK);
      continue;
    }
    if (tag === 'artwork') {
      const artwork: TextPiece[] = [];
      collect(childrenOf(node, tag), artwork, context);
      out.push({
        literal: artwork.map((part) => pieceText(part) ?? '\n\n').join(''),
      });
      continue;
    }
    if (tag === 'paragraph' || tag === 't') {
      out.push(null);
      collect(childrenOf(node, tag), out, context);
      out.push(null);
      continue;
    }
    const block = BLOCKS.has(tag);
    if (block) out.push(LINE_BREAK);
    collect(childrenOf(node, tag), out, context);
    if (block) out.push(LINE_BREAK);
  }
}

/**
 * Flattens mixed content to text (inline xref → its label or id, `<br/>` →
 * newline) with email-shaped tokens replaced.
 */
function flatten(nodes: readonly XNode[], context?: TextContext): string {
  const out: TextPiece[] = [];
  collect(nodes, out, context);
  return scrubEmails(renderPieces(out));
}

function pieceText(piece: TextPiece): string | undefined {
  if (typeof piece === 'string') return piece;
  if (piece === LINE_BREAK) return '\n';
  if (piece && 'literal' in piece) return piece.literal;
  if (piece && 'anchor' in piece) return piece.anchor;
  if (piece && 'citation' in piece) return inlineXref(piece.citation.ref, piece.citation.label);
  return;
}

function citationOf(piece: TextPiece | undefined): Citation | undefined {
  return piece && typeof piece === 'object' && 'citation' in piece ? piece.citation : undefined;
}

function renderCitation(
  { ref, label, style }: Citation,
  sections: string[],
  display: boolean,
): string {
  if (label) return label;
  const locators: string[] = [];
  if (sections.length) {
    const list = sections.join(', ');
    locators.push(
      style === 'bare' ? list : `${sections.length === 1 ? 'Section' : 'Sections'} ${list}`,
    );
  }
  if (display) {
    if (ref.appendix) locators.push(`Appendix ${ref.appendix}`);
    if (ref.table) locators.push(`Table ${ref.table}`);
    if (ref.page) locators.push(`Page ${ref.page}`);
  }
  if (!locators.length) return ref.id;
  const locator = locators.join(', ');
  if (style === 'bare') return locator;
  if (style === 'of') return `${locator} of ${ref.id}`;
  if (style === 'parens') return `${ref.id} (${locator})`;
  return `${ref.id}, ${locator}`;
}

/** Historical cell spellings, including separated citations before non-section locators. */
const PRIOR_MODES = ['legacy', 'bracketed', 'sectioned', 'separated'] as const;

function renderPieces(
  pieces: readonly TextPiece[],
  mode: 'display' | (typeof PRIOR_MODES)[number] = 'display',
): string {
  const blocks: string[] = [];
  const separated = mode === 'display' || mode === 'separated';
  let prose: string[] = [];
  const flush = () => {
    const text = cleanText(prose.join(''));
    if (text) blocks.push(text);
    prose = [];
  };
  for (let index = 0; index < pieces.length; index++) {
    const part = pieces[index];
    if (typeof part === 'string') prose.push(part);
    else if (part === LINE_BREAK) prose.push('\n');
    else if (part && 'anchor' in part)
      prose.push(mode === 'legacy' ? part.anchor : `[${part.anchor}]`);
    else if (part && 'citation' in part) {
      const { ref, label, style } = part.citation;
      const previous = citationOf(pieces[index - 1])?.ref;
      const sectionPair =
        previous?.type === 'rfc' && ref.type === 'rfc' && (previous.section || ref.section);
      if ((separated && previous) || (mode === 'sectioned' && sectionPair)) prose.push(', ');
      if (separated && ref.type === 'rfc-errata' && !label && ref.url) {
        prose.push(`RFC Errata ${ref.id}`);
        continue;
      }
      if (
        mode === 'legacy' ||
        mode === 'bracketed' ||
        (ref.type !== 'rfc' && (mode !== 'display' || ref.type !== 'draft'))
      ) {
        prose.push(inlineXref(ref, label));
        continue;
      }
      const sections = ref.section ? [ref.section] : [];
      // Adjacent bare locators of the same document inherit the citation's label format.
      if (ref.section && !label && style !== 'bare') {
        for (let following = index + 1; following < pieces.length; following++) {
          const next = pieces[following];
          if (typeof next === 'string' && !next.trim()) continue;
          const bare = citationOf(next);
          if (
            bare?.ref.type !== ref.type ||
            bare.ref.id !== ref.id ||
            bare.style !== 'bare' ||
            !bare.ref.section ||
            (mode === 'display' && (bare.ref.table || bare.ref.page || bare.ref.appendix)) ||
            bare.label
          )
            break;
          sections.push(bare.ref.section);
          index = following;
        }
      }
      prose.push(renderCitation(part.citation, sections, mode === 'display'));
    } else {
      flush();
      if (part && 'literal' in part && part.literal) blocks.push(part.literal);
    }
  }
  flush();
  return blocks.join('\n\n');
}

interface MarkedField {
  bare: string[];
  display: string;
  prior: string[];
}

/** Keep each cell's old spelling and remove only structurally trailing note anchors. */
function recordField(nodes: readonly XNode[], context: TextContext): string | MarkedField {
  const pieces: TextPiece[] = [];
  collect(nodes, pieces, context);
  const display = renderPieces(pieces);
  const lastAnchor = pieces.findLastIndex(
    (piece) => piece !== null && typeof piece === 'object' && 'anchor' in piece,
  );
  if (lastAnchor < 0 && !pieces.some(citationOf)) return display;
  const prior = PRIOR_MODES.map((mode) => renderPieces(pieces, mode));
  if (lastAnchor < 0) {
    return prior.every((text) => text === display) ? display : { display, prior, bare: [] };
  }
  const lastText = pieces.findLastIndex((piece) =>
    typeof piece === 'string'
      ? !!piece.trim()
      : piece !== null && piece !== LINE_BREAK && !('anchor' in piece),
  );
  const bare: string[] = [];
  if (lastText < lastAnchor) {
    const body = pieces.slice(0, lastText + 1);
    for (const mode of PRIOR_MODES) {
      if (mode !== 'legacy') bare.push(renderPieces(body, mode));
    }
    bare.push(renderPieces(body));
  }
  return { display, prior, bare };
}

/** Inline xref text: the label (plus the target when the label hides it), else the id. */
function inlineXref(ref: Reference, label: string): string {
  if (!label) return ref.id;
  if (ref.type === 'uri' && ref.url) return `${label} (${ref.url})`;
  if (ref.type === 'registry' && !label.includes(ref.id)) return `${label} (${ref.id})`;
  return label;
}

const SECTION_IN_LABEL = /(?:\bSection\s+|§\s*)((?:\d+|[A-Z](?=\.))(?:\.[0-9A-Za-z]+)*)/i;

/**
 * Normalizes one xref. Returns `undefined` for person xrefs, `mailto:` URIs, and
 * xrefs with nothing to identify them.
 */
export function parseReference(
  attrs: Readonly<Record<string, string>>,
  label: string,
): Reference | undefined {
  const type = attrs.type?.trim().toLowerCase();
  if (type && DROPPED.has(type)) return;
  const raw = (attrs.data ?? '').trim();
  if (/^mailto:/i.test(raw)) return;
  const data = scrubEmails(raw);

  let ref: Reference | undefined;
  switch (type) {
    case 'rfc': {
      const number = /^rfc\s*0*(\d+)$/i.exec(data)?.[1];
      if (number)
        ref = {
          type: 'rfc',
          id: `RFC ${number}`,
          url: `https://www.rfc-editor.org/rfc/rfc${number}.html`,
        };
      else if (data) ref = { type: 'rfc', id: data };
      break;
    }
    case 'draft': {
      const name = /^rfc-/i.test(data) ? `draft-${data.slice(4)}` : data;
      if (name)
        ref = {
          type: 'draft',
          id: name,
          ...(data === raw
            ? { url: `https://datatracker.ietf.org/doc/${encodeURIComponent(name)}/` }
            : {}),
        };
      break;
    }
    case 'registry':
      if (data)
        ref = {
          type: 'registry',
          id: data,
          ...(data === raw ? { url: `${ASSIGNMENTS}${encodeURIComponent(data)}` } : {}),
        };
      break;
    case 'uri':
      if (data) {
        // A URL carrying an address cannot keep it and still resolve, so it loses `url`.
        ref = {
          type: 'uri',
          id: data,
          ...(data === raw && /^https?:\/\//i.test(data) ? { url: data } : {}),
        };
      }
      break;
    case 'rfc-errata':
      if (data) {
        ref = {
          type: 'rfc-errata',
          id: data,
          ...(/^\d+$/.test(data) ? { url: `https://www.rfc-editor.org/errata/eid${data}` } : {}),
        };
      }
      break;
    case 'note':
      if (data) ref = { type: 'note', id: data };
      break;
    default:
      if (data || label) ref = { type: 'text', id: data || scrubEmails(label) };
  }
  if (!ref) return;

  const section = attrs.section?.trim() || SECTION_IN_LABEL.exec(label)?.[1];
  if (section) ref.section = scrubEmails(section);
  if (ref.type === 'rfc' || ref.type === 'draft') {
    for (const key of ['appendix', 'table', 'page'] as const) {
      const value = attrs[key]?.trim();
      if (value) ref[key] = scrubEmails(value);
    }
  }
  if (label && label !== ref.id && labelAddsMore(label, [ref.id, data, 'section', section]))
    ref.label = scrubEmails(label);
  return ref;
}

/** True when the label carries tokens beyond the id, data, and section. */
function labelAddsMore(label: string, known: readonly (string | undefined)[]): boolean {
  const covered = new Set(normalizeForSearch(known.filter(Boolean).join(' ')).split(' '));
  return normalizeForSearch(label)
    .split(' ')
    .some((token) => token && !covered.has(token));
}

function referenceFrom(node: XNode): Reference | undefined {
  return parseReference(attrsOf(node), flatten(childrenOf(node, 'xref')));
}

function parseNote(node: XNode, tag: string, context: TextContext): RegistryNote | undefined {
  const text = flatten(childrenOf(node, tag), context);
  if (!text) return;
  const { anchor, title } = attrsOf(node);
  return {
    text,
    ...(anchor ? { anchor } : {}),
    ...(title ? { title: scrubEmails(cleanText(title)) } : {}),
  };
}

function parseRange(node: XNode): RegistrationRange | undefined {
  let range = '';
  let procedure: string | undefined;
  let note: string | undefined;
  for (const child of childrenOf(node, 'range')) {
    const tag = tagOf(child);
    if (tag === 'value') range = flatten(childrenOf(child, tag));
    else if (tag === 'registration_rule') procedure = flatten(childrenOf(child, tag)) || undefined;
    else if (tag === 'note') note = flatten(childrenOf(child, tag)) || undefined;
  }
  if (!range) return;
  return { range, ...(procedure ? { procedure } : {}), ...(note ? { note } : {}) };
}

/** A label is prose, not part of the target. Direct references win even when they follow the field. */
function distinctFieldReferences(direct: Reference[], nested: Reference[]): Reference[] {
  if (!nested.length) return nested;
  const key = ({ type, id, section, appendix, table, page, url }: Reference) =>
    JSON.stringify([type, id, section, appendix, table, page, url]);
  const seen = new Set(direct.map(key));
  return nested.filter((ref) => {
    const target = key(ref);
    if (seen.has(target)) return false;
    seen.add(target);
    return true;
  });
}

/**
 * Parses one record. Field text is email-scrubbed except the key column
 * (`value`, else `number`, else the first field): a key is a registered
 * identifier, and some are email-shaped (the TLS exporter label
 * `TEAPbindkey@ietf.org`), so scrubbing it would replace the registration itself.
 */
function parseRecord(node: XNode, columns: Set<string>, rootId: string): RegistryRecord {
  const raw = new Map<string, string>();
  const fieldAttributes = new Map<string, Record<string, string>>();
  const references: Reference[] = [];
  const nested: Reference[] = [];
  const context = { fieldReferences: nested };
  let templateReferences: Reference[] | undefined;
  let alternatives: Map<string, (string | MarkedField)[]> | undefined;

  for (const child of childrenOf(node, 'record')) {
    const tag = tagOf(child);
    if (tag === undefined || tag === TEXT || DROPPED.has(tag)) continue;
    if (tag === 'xref') {
      const ref = referenceFrom(child);
      if (ref) references.push(ref);
      continue;
    }
    const cell = recordField(childrenOf(child, tag), context);
    const text = typeof cell === 'string' ? cell : cell.display;
    if (!text) continue;
    const previous = raw.get(tag);
    raw.set(tag, previous === undefined ? text : `${previous}\n${text}`);
    if (previous !== undefined || typeof cell !== 'string') {
      alternatives ??= new Map();
      const existing = alternatives.get(tag);
      if (existing) existing.push(cell);
      else alternatives.set(tag, previous === undefined ? [cell] : [previous, cell]);
    }
    columns.add(tag);
    const attrs = attrsOf(child);
    if (Object.keys(attrs).length > 0 && !fieldAttributes.has(tag)) fieldAttributes.set(tag, attrs);
    if (tag === 'file' && attrs.type === 'template') {
      const ref = templateReference(text, attrs, rootId);
      if (ref) {
        templateReferences ??= [];
        templateReferences.push(ref);
      }
    }
  }

  const valueField = raw.has('value')
    ? 'value'
    : raw.has('number')
      ? 'number'
      : raw.keys().next().value;
  const fields = new Map(
    [...raw].map(([tag, text]) => [tag, tag === valueField ? text : scrubEmails(text)]),
  );
  const value = valueField === undefined ? undefined : fields.get(valueField);
  let comparisonValues: Record<string, string[]> | undefined;
  // Full-text matching retains the previous field spelling even when display changes.
  let searchFields: string[] | undefined;
  if (alternatives) {
    searchFields = [];
    for (const [tag, text] of fields) {
      const other = alternatives.get(tag);
      if (!other) {
        searchFields.push(text);
        continue;
      }
      const scrub = tag === valueField ? (entry: string) => entry : scrubEmails;
      // Join like spellings across occurrences. Never split a single cell at a line break.
      const values = new Set(
        PRIOR_MODES.map((_, i) =>
          scrub(other.map((cell) => (typeof cell === 'string' ? cell : cell.prior[i])).join('\n')),
        ),
      );
      values.add(text);
      searchFields.push(...values);
      for (const cell of other) {
        if (typeof cell === 'string') values.add(scrub(cell));
        else
          for (const spelling of [cell.display, ...cell.prior, ...cell.bare])
            values.add(scrub(spelling));
      }
      values.delete(text);
      values.delete('');
      if (values.size > 0) {
        comparisonValues ??= Object.create(null) as Record<string, string[]>;
        comparisonValues[tag] = [...values];
      }
    }
  }
  const { date, updated } = attrsOf(node);
  const fieldReferences = distinctFieldReferences(references, nested);
  return {
    fields: Object.fromEntries(fields),
    references,
    searchText: toSearchText(
      ...(searchFields ?? fields.values()),
      ...references.map((ref) => ref.id),
      ...fieldReferences.map((ref) => ref.id),
    ),
    ...(fieldReferences.length ? { fieldReferences } : {}),
    ...(comparisonValues ? { comparisonValues } : {}),
    ...(templateReferences ? { templateReferences } : {}),
    ...(fieldAttributes.size > 0 ? { fieldAttributes: Object.fromEntries(fieldAttributes) } : {}),
    ...(value !== undefined && valueField !== undefined ? { value, valueField } : {}),
    ...(date ? { registered: date } : {}),
    ...(updated ? { updated } : {}),
  };
}

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/**
 * Links one `<file>` the way IANA's registry stylesheet does: an absolute URL as
 * given (a protocol-relative one on https), a MIB module at
 * `/assignments/<name>`, a file naming a `registry` under that registry, and any
 * other file under the root registry.
 */
function parseFile(node: XNode, rootId: string): RegistryFile | undefined {
  const text = flatten(childrenOf(node, 'file'));
  if (!text) return;
  return resolveFile(text, attrsOf(node), rootId);
}

function resolveFile(
  text: string,
  { type, registry }: Record<string, string>,
  rootId: string,
): RegistryFile {
  let url: string;
  if (/^https?:\/\//i.test(text)) url = text;
  else if (text.startsWith('//')) url = `https:${text}`;
  else if (type === 'mib') url = `${ASSIGNMENTS}${encodePath(text)}`;
  else url = `${ASSIGNMENTS}${encodeURIComponent(registry?.trim() || rootId)}/${encodePath(text)}`;
  return { ...(type ? { type } : {}), url };
}

function templateReference(
  text: string,
  attrs: Record<string, string>,
  rootId: string,
): Reference | undefined {
  const registry = attrs.registry ?? rootId;
  if (scrubEmails(text) !== text || scrubEmails(registry) !== registry) return;
  if (/^[a-z][a-z\d+.-]*:/i.test(text) && !/^https?:\/\//i.test(text)) return;
  const { url } = resolveFile(text, attrs, rootId);
  const parsed = URL.parse(url);
  if (!parsed || parsed.username || parsed.password) return;
  return { type: 'uri', id: url, url, label: 'template' };
}

interface TableWalk {
  /** Category text, read at the root only. */
  category?: string;
  /** Nested tables collected depth-first in document order. */
  nested: RegistryTable[];
  /** The root `<registry id>`, which relative file pointers resolve under. */
  rootId: string;
}

/**
 * Parses one `<registry>` element. Nested tables are pushed onto `walk.nested`
 * before their own children, so the list is depth-first in document order.
 * `<people>`, `<expert>`, `<created>`, and other unmodeled elements are skipped.
 */
function parseTable(
  node: XNode,
  walk: TableWalk,
  nesting: { isRoot: boolean; parentId?: string },
): RegistryTable {
  const id = attrsOf(node).id ?? '';
  const table: RegistryTable = {
    id,
    title: '',
    columns: [],
    files: [],
    notes: [],
    ranges: [],
    records: [],
    references: [],
    ...(nesting.parentId ? { parentId: nesting.parentId } : {}),
  };
  if (!nesting.isRoot) walk.nested.push(table);
  const columns = new Set<string>();
  let noteTargets: Set<string> | undefined;
  const noteContext = {
    registryTarget(target: string) {
      noteTargets ??= new Set();
      noteTargets.add(target);
    },
  };

  for (const child of childrenOf(node, 'registry')) {
    const tag = tagOf(child);
    if (tag === undefined || tag === TEXT) continue;
    switch (tag) {
      case 'title':
        table.title = flatten(childrenOf(child, tag));
        break;
      case 'category':
        if (nesting.isRoot) {
          const category = flatten(childrenOf(child, tag));
          if (category) walk.category = category;
        }
        break;
      case 'updated': {
        const updated = flatten(childrenOf(child, tag));
        if (updated) table.updated = updated;
        break;
      }
      case 'registration_rule': {
        const rule = flatten(childrenOf(child, tag));
        if (rule) table.registrationRule = rule;
        break;
      }
      case 'description': {
        const description = flatten(childrenOf(child, tag));
        if (description) table.description = description;
        break;
      }
      case 'xref': {
        const ref = referenceFrom(child);
        if (ref) table.references.push(ref);
        break;
      }
      case 'note':
      case 'footnote': {
        const note = parseNote(child, tag, noteContext);
        if (note) table.notes.push(note);
        break;
      }
      case 'range': {
        const range = parseRange(child);
        if (range) table.ranges.push(range);
        break;
      }
      case 'record':
        table.records.push(parseRecord(child, columns, walk.rootId));
        break;
      case 'registry':
        parseTable(
          child,
          walk,
          nesting.isRoot ? { isRoot: false } : { isRoot: false, parentId: id },
        );
        break;
      case 'file':
      case 'files':
        for (const fileNode of tag === 'file' ? [child] : childrenOf(child, tag)) {
          if (tagOf(fileNode) !== 'file') continue;
          const file = parseFile(fileNode, walk.rootId);
          if (file) table.files.push(file);
        }
        break;
    }
  }
  table.columns = [...columns];
  if (noteTargets) table.noteRegistryTargets = [...noteTargets];
  return table;
}

function holdsRecord(node: XNode): boolean {
  const tag = tagOf(node);
  if (tag === undefined || tag === TEXT) return false;
  return tag === 'record' || childrenOf(node, tag).some(holdsRecord);
}

/** A recordless file carries a title and has no stranded record elements. */
function assertRecordless(url: string, root: RegistryTable, rootNode: XNode): void {
  if (!root.title) {
    throw upstreamUnreadable(`${url} parsed to zero records and has no registry title.`, { url });
  }
  if (holdsRecord(rootNode)) {
    throw upstreamUnreadable(`${url} parsed to zero records although it holds <record> elements.`, {
      url,
    });
  }
}

/**
 * Parses an IANA registry XML file. Throws `upstream_unreadable` when the body
 * holds `<!DOCTYPE` anywhere, in any case (the parser would expand the entities
 * it declares), fails to parse, has no `<registry>` root, or holds no records
 * and fails the record-less checks.
 */
export function parseXmlRegistry(xml: string, url: string): XmlRegistry {
  if (/<!DOCTYPE/i.test(xml)) {
    throw upstreamUnreadable(`${url} holds a DOCTYPE; registry XML never does.`, { url });
  }
  let document: XNode[];
  try {
    document = parser.parse(xml) as XNode[];
  } catch (error) {
    throw upstreamUnreadable(`${url} is not well-formed XML.`, { url }, { cause: error });
  }
  const rootNode = document.find((node) => tagOf(node) === 'registry');
  if (!rootNode) throw upstreamUnreadable(`${url} has no <registry> root element.`, { url });
  if (!hasClosedRegistryDocument(xml)) {
    throw upstreamUnreadable(`${url} is not well-formed XML around its registry closing tag.`, {
      url,
    });
  }

  const walk: TableWalk = { nested: [], rootId: attrsOf(rootNode).id ?? '' };
  const root = parseTable(rootNode, walk, { isRoot: true });
  const recordCount = walk.nested.reduce(
    (sum, table) => sum + table.records.length,
    root.records.length,
  );
  if (recordCount === 0) assertRecordless(url, root, rootNode);

  return {
    id: root.id,
    title: root.title,
    root,
    subregistries: walk.nested,
    recordCount,
    ...(walk.category ? { category: walk.category } : {}),
    ...(root.updated ? { updated: root.updated } : {}),
  };
}
