# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.4.0](changelog/0.4.x/0.4.0.md) — 2026-12-28

Look up top-level domains in the IANA Root Zone Database, filter records across tables by date and trace obsolete RFCs to their replacements.

## [0.3.3](changelog/0.3.x/0.3.3.md) — 2026-12-26

Registry records expose citations nested in fields, and RFC status lookups recognize section and appendix references copied from IANA.

## [0.3.2](changelog/0.3.x/0.3.2.md) — 2026-12-03

Restore registry search and expand lookup and paging support.

## [0.3.1](changelog/0.3.x/0.3.1.md) — 2026-11-21

Resolve covering IP blocks directly from IANA address registries.

## [0.3.0](changelog/0.3.x/0.3.0.md) — 2026-10-31

Preserve complete registry text and resolve protocol assignments through their references.

## [0.2.1](changelog/0.2.x/0.2.1.md) — 2026-10-17

Exact registry ranges, canonical language tags, and bounded batches.

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-10-02 · ⚠️ Breaking

BCP, STD, and FYI series resolve in iana_get_rfc_status, iana_get_registry_records looks up any column, and iana_search_registries ranks the closest titles first, singular and plural alike.

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-10-01

First published release — ten read-only tools that look up IANA protocol registry entries, search and read any IANA registry, and report RFC and Internet-Draft status, all from keyless live sources.

## [0.1.0](changelog/0.1.x/0.1.0.md) — 2026-09-29

Unpublished project scaffold from @cyanheads/mcp-ts-core — no package was released under this version.
