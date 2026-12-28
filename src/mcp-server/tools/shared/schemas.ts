/**
 * @fileoverview Zod pieces every tool shares: the blank-as-unset input wrapper
 * (form clients submit every optional field, blank), digit-string integers, the
 * token-search input, the `limit` and `offset` inputs, and the `source` and
 * `references` output shapes.
 * @module mcp-server/tools/shared/schemas
 */

import { z } from '@cyanheads/mcp-ts-core';
import { createCounter } from '@cyanheads/mcp-ts-core/utils';
import { getIanaConfig } from '@/config/iana-config.js';
import { normalizeForSearch } from '@/services/registry/search-text.js';

const widenedInputs = createCounter(
  'mcp.iana.input.widened',
  'Accepted input values normalized from a spelling absent from the legacy schema',
  '{input}',
);

function normalizeBlank(value: unknown, normalize: (trimmed: string) => unknown) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : normalize(trimmed);
}

/**
 * Wraps an optional input so a blank or whitespace-only string parses as unset.
 * A non-blank string is trimmed, then passed through `normalize` (case-fold,
 * prefix/suffix strip, digit-string → number) before the inner schema checks it.
 */
export function blankAsUnset<T extends z.ZodType>(
  schema: T,
  normalize: (trimmed: string) => unknown = (trimmed) => trimmed,
) {
  return z.preprocess((value) => normalizeBlank(value, normalize), schema);
}

/** The raw wire description may differ from the validated normalized value. */
export function normalizedInput<T extends z.ZodType>(
  schema: T,
  normalize: (value: unknown) => unknown,
  raw: Record<string, unknown>,
) {
  if (!getIanaConfig().widenInputSchemas) return z.preprocess(normalize, schema);
  return z
    .preprocess((value) => {
      const normalized = normalize(value);
      if (
        value !== undefined &&
        !Object.is(value, normalized) &&
        !schema.safeParse(value).success &&
        schema.safeParse(normalized).success
      ) {
        widenedInputs.add(1);
      }
      return normalized;
    }, schema)
    .meta(raw);
}

/** Required text keeps blank values for the field's own validation. */
export function trimmedStringInput<T extends z.ZodString>(schema: T, pattern: RegExp) {
  return normalizedInput(schema, (value) => (typeof value === 'string' ? value.trim() : value), {
    pattern: pattern.source,
    minLength: undefined,
    maxLength: undefined,
  });
}

/** Optional text with a raw pattern matching its accepted whitespace and spelling. */
export function rawStringInput<T extends z.ZodType>(
  schema: T,
  pattern: RegExp,
  normalize: (trimmed: string) => unknown = (trimmed) => trimmed,
) {
  return normalizedInput(schema, (value) => normalizeBlank(value, normalize), {
    pattern: pattern.source,
    minLength: undefined,
    maxLength: undefined,
  });
}

/** Keep type, length and pattern errors actionable without changing the advertised grammar. */
export function formattedString(pattern: RegExp, hint: string, maxLength?: number) {
  const text = z.string(hint);
  return (maxLength === undefined ? text : text.max(maxLength, hint)).regex(pattern, hint);
}

/** All numeric checks share one recovery hint, including fractions and unsafe integers. */
export function wholeNumber(hint: string, min: number, max?: number) {
  const number = z.number(hint).int(hint).min(min, hint);
  return max === undefined ? number : number.max(max, hint);
}

/** Accepts a number or its decimal spelling. Empty form fields retain the schema default. */
export function integerInput<T extends z.ZodType<number | undefined>>(schema: T, digits = 15) {
  const numeral = `\\d{1,${digits}}`;
  const decimal = new RegExp(`^${numeral}$`);
  const rawPattern = `^\\s*(?:${numeral}\\s*)?$`;
  return normalizedInput(
    schema,
    (value) =>
      normalizeBlank(value, (trimmed) => (decimal.test(trimmed) ? Number(trimmed) : trimmed)),
    { type: undefined, anyOf: [{ type: 'integer' }, { type: 'string', pattern: rawPattern }] },
  );
}

/**
 * A token-search input (`keyword`, `organization`, `description`, `contains`,
 * `query`): 2–100 characters holding at least one letter or digit. Punctuation
 * and spaces alone compile to no search tokens and would match nothing. A
 * refinement, not a `pattern`: `\p{L}` needs the `u` flag, and an ASCII class
 * would reject the CJK names the search normalizer keeps.
 */
export function searchWords() {
  return z
    .string()
    .min(2)
    .max(100)
    .refine(
      (text) => normalizeForSearch(text) !== '',
      'Must contain at least one letter or digit; punctuation and spaces alone match nothing.',
    );
}

/** An optional token search accepts a blank form value or two to 100 trimmed characters. */
export function optionalSearchInput() {
  return rawStringInput(searchWords().optional(), /^\s*(?:\S[\s\S]{0,98}\S\s*)?$/);
}

/** A requested result limit, clamped by default or validated against the cap in strict mode. */
export function limitInput(max: number, fallback: number) {
  const { clampLimits } = getIanaConfig();
  const hint = clampLimits
    ? `Pass a positive whole number within the safe integer range, such as ${fallback}.`
    : `Pass a whole number from 1 to ${max}, such as ${fallback}.`;
  const limit = wholeNumber(hint, 1, clampLimits ? undefined : max);
  const input = integerInput(limit.default(fallback), 16);
  const advertised = clampLimits ? input.meta({ ...input.meta(), maximum: undefined }) : input;
  return advertised.describe(
    clampLimits
      ? `Requested maximum results as a positive safe integer. Values above ${max} are clamped to ${max} and disclosed as requested_limit and effective_limit. Default ${fallback}.`
      : `Maximum results, 1–${max}. Default ${fallback}.`,
  );
}

/**
 * An `offset` input for a list mode: integer 0 or more, blank or a digit string
 * accepted, default 0. `mode` names the list mode it pages when the tool also
 * has exact-value modes, which ignore it.
 */
export function offsetInput(mode?: string) {
  const matches = mode ? `${mode} matches` : 'matches';
  const hint =
    'Pass a whole number of 0 or more, such as 25, or reuse next_offset from the previous response.';
  return integerInput(wholeNumber(hint, 0).default(0)).describe(
    `Number of ${matches} to skip; pass the next_offset of the previous response to get the next page. Default 0.`,
  );
}

/** Provenance every registry-backed output carries. */
export const SourceSchema = z
  .object({
    registry_id: z.string().describe('Id of the registry file that answered.'),
    url: z.string().describe('The file fetched from iana.org.'),
    registry_updated: z
      .string()
      .optional()
      .describe("The registry's own last-updated date; absent for the protocol index."),
    fetched_at: z.string().describe('ISO 8601 time of the last successful fetch or revalidation.'),
    stale: z
      .boolean()
      .describe('True when a refresh failed and a cached copy up to 7 days old answered.'),
  })
  .describe('Provenance and freshness of the answer.');

/** One normalized registry reference. */
export const ReferenceSchema = z
  .object({
    type: z
      .enum(['rfc', 'draft', 'uri', 'registry', 'rfc-errata', 'note', 'text'])
      .describe('Reference kind.'),
    id: z.string().describe('E.g. "RFC 9110", a draft name, a registry id, or a URL.'),
    section: z.string().optional().describe('Section, e.g. "15.5.5".'),
    appendix: z.string().optional().describe('Appendix locator, e.g. "B.1".'),
    table: z.string().optional().describe('Table locator in the cited document, e.g. "7".'),
    page: z.string().optional().describe('Page locator in the cited document.'),
    label: z.string().optional().describe('Label text, when it adds to the id and locators.'),
    url: z.string().optional().describe('URL of the reference.'),
  })
  .describe('A defining reference.');
