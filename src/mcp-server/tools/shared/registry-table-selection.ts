/**
 * @fileoverview Match each eligible table once, keeping the source table intact
 * for column validation, nested metadata and unfiltered record counts.
 * @module mcp-server/tools/shared/registry-table-selection
 */
import { z } from '@cyanheads/mcp-ts-core';
import type { RegistryRecord, RegistryTable } from '@/services/registry/types.js';
import { matchRegistryRecords } from './registry-record-match.js';

interface Filters {
  changed_since?: string | undefined;
  contains?: string | undefined;
  field?: string | undefined;
  value?: string | undefined;
}

/** The first usable IANA record stamp, expanded to a day for comparison only. */
function stamp(row: RegistryRecord) {
  for (const raw of [row.updated, row.registered, row.fields.date, row.fields.registration_date]) {
    if (!raw) continue;
    const day = raw.length === 7 ? `${raw}-01` : raw;
    if (z.regexes.date.test(day)) return day;
  }
  return;
}

/** A selected table always yields a page, even on a miss. Discovery needs one unambiguous hit. */
export function selectRegistryRecords(
  registryId: string,
  selected: RegistryTable | undefined,
  populated: readonly RegistryTable[],
  { changed_since: since, contains, field, value }: Filters,
  firstPage: boolean,
) {
  const discover =
    !selected &&
    populated.length > 1 &&
    (value !== undefined || contains !== undefined || since !== undefined);
  const candidates = selected ? [selected] : discover ? populated : [];
  const wanted = value === undefined ? undefined : field?.toLowerCase();
  let undated = 0;
  const searched = candidates.flatMap((table) => {
    const column =
      wanted === undefined
        ? undefined
        : table.columns.find((name) => name.toLowerCase() === wanted);
    if (wanted !== undefined && column === undefined && table.records.length > 0) return [];
    const key = table.columns.includes('value')
      ? 'value'
      : table.columns.includes('number')
        ? 'number'
        : table.columns[0];
    const eligible =
      since === undefined
        ? table
        : {
            ...table,
            records: table.records.filter((row) => {
              const date = stamp(row);
              if (date === undefined) {
                undated++;
                return false;
              }
              return date >= since;
            }),
          };
    const result = matchRegistryRecords(
      eligible,
      registryId,
      column ?? key,
      column !== undefined,
      value,
      contains,
      firstPage && !discover,
    );
    return [{ table, key, field: column, ...result }];
  });
  const hits = discover
    ? searched.filter((hit) => hit.matches.length || hit.holders.length)
    : searched;
  const [only] = hits;
  const page = hits.length === 1 && (!discover || only?.matches.length) ? only : undefined;
  return {
    discover,
    page,
    hits,
    undated,
    unknownField: candidates.length > 0 && !searched.length ? field : undefined,
  };
}
