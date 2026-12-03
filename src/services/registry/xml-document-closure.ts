/** @fileoverview Checks that lenient XML parsing has received one closed registry document. */

const TAG = /<(\/?)([^\s<>"'=!?/]+)(?=[\t\r\n ]|\/?>)((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>/y;
const PROCESSING_TARGET = /^([\p{L}_:][\p{L}\p{N}\p{M}_.:\u00b7\u203f\u2040-]*)(?=[\t\r\n ]|$)/u;
const OUTSIDE_WHITESPACE = /^[\t\n\r ]*$/;

/** Checks element balance and the document boundary without interpreting entities or field text. */
export function hasClosedRegistryDocument(xml: string): boolean {
  const open: string[] = [];
  let rootSeen = false;
  let at = xml.charCodeAt(0) === 0xfeff ? 1 : 0;
  const documentStart = at;
  while (at < xml.length) {
    const markup = xml.indexOf('<', at);
    const limit = markup === -1 ? xml.length : markup;
    if (!open.length && !OUTSIDE_WHITESPACE.test(xml.slice(at, limit))) return false;
    if (markup === -1) break;
    if (xml.startsWith('<!--', markup)) {
      const commentEnd = xml.indexOf('--', markup + 4);
      if (commentEnd === -1 || xml[commentEnd + 2] !== '>') return false;
      at = commentEnd + 3;
      continue;
    }
    if (xml.startsWith('<?', markup)) {
      const end = xml.indexOf('?>', markup + 2);
      if (end === -1) return false;
      const target = PROCESSING_TARGET.exec(xml.slice(markup + 2, end))?.[1];
      if (
        !target ||
        (target.toLowerCase() === 'xml' && (target !== 'xml' || markup !== documentStart))
      )
        return false;
      at = end + 2;
      continue;
    }
    if (xml.startsWith('<![CDATA[', markup)) {
      const end = xml.indexOf(']]>', markup + 9);
      if (!open.length || end === -1) return false;
      at = end + 3;
      continue;
    }
    TAG.lastIndex = markup;
    const tag = TAG.exec(xml);
    if (!tag) return false;
    const [, closing, name, rest] = tag;
    if (!name || rest === undefined) return false;
    if (closing) {
      if (!OUTSIDE_WHITESPACE.test(rest) || open.pop() !== name) return false;
    } else {
      if (!open.length) {
        if (rootSeen || name !== 'registry') return false;
        rootSeen = true;
      }
      if (!rest.endsWith('/')) open.push(name);
    }
    at = TAG.lastIndex;
  }
  return rootSeen && open.length === 0;
}
