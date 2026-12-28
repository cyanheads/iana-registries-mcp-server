<div align="center">
  <h1>@cyanheads/iana-registries-mcp-server</h1>
  <p><b>Look up IANA ports, media types, HTTP status codes and fields, URI schemes, enterprise numbers, BCP 47 tags, and top-level domains. Search protocol registries and check RFC status via MCP. STDIO or Streamable HTTP.</b>
  <div>11 Tools • 1 Skill</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.4.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/iana-registries-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/iana-registries-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/iana-registries-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/iana-registries-mcp-server/releases/latest/download/iana-registries-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22iana-registries-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fiana-registries-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://iana-registries.caseyjhand.com/mcp](https://iana-registries.caseyjhand.com/mcp)

</div>

---

## Overview

Check a protocol assignment against IANA, look up a top-level domain in the Root Zone Database, or trace a specification through the RFC Editor and IETF Datatracker. No API key required.

### Tools

| Tool | Description |
|:---|:---|
| `iana_lookup_port` | Service name and port assignments by port number, service name, or keyword, per transport, with the port's RFC 6335 class |
| `iana_lookup_media_type` | Registered media (MIME) types by exact type or keyword, with status, replacement, and registration-template statements |
| `iana_lookup_http_status` | An HTTP status code by number, or reason phrases by keyword; an unassigned code reports its range |
| `iana_lookup_http_field` | Registered HTTP field (header and trailer) names with status and Structured Field type |
| `iana_lookup_uri_scheme` | Registered URI schemes with status, description, and well-known URI support |
| `iana_lookup_pen` | Private Enterprise Numbers by number or OID under `1.3.6.1.4.1`, or by organization name |
| `iana_lookup_language_tag` | Validate and canonicalize a BCP 47 language tag subtag by subtag, or search subtags by description |
| `iana_lookup_tld` | Top-level domains by name, manager, type or status, with delegation details and recorded WHOIS and RDAP endpoints |
| `iana_get_rfc_status` | Current status and relations of up to 10 RFCs, Internet-Drafts, or BCP/STD/FYI series per call |
| `iana_search_registries` | Find any registry or sub-registry in the IANA protocol index by keyword |
| `iana_get_registry_records` | Read and filter the records of any IANA XML registry by id, value, text or date |

## Capability reference

### `iana_lookup_port` <sub>tool</sub>

- One of `port` (0–65535), `service` (exact name), or `keyword`; `transport` (`tcp`, `udp`, `sctp`, `dccp`) filters every mode
- When `keyword` has no whole-token match, tokens of three or more characters can match the start of service-name tokens. For example, `postgres` finds the TCP and UDP `postgresql` assignments on port 5432. An exact service-name miss suggests up to five names and gives the total.
- Each row carries `state` (`assigned`, `reserved`, `unassigned`, `unnamed`) and its transport; port mode adds `port_class` (`system`, `user`, `dynamic`) and the range rows that contain the port

---

### `iana_lookup_media_type` <sub>tool</sub>

- One of `type` (e.g. `application/json`; parameters after `;` are dropped) or `keyword`; `top_level` narrows keyword mode
- `keyword` matches registered type names and status annotations, never file extensions; a one-word keyword shaped like an extension (`jpg`, `.mp3`, `*.jpg`) gets a notice saying so, unless a registered top-level type or subtype is named that word (`png` stays quiet: `image/png` exists)
- `status` is `current`, `deprecated`, or `obsoleted`, with `replaced_by` when the registry names a replacement
- `type` mode also reads the registration template and returns its file-extension, intended-usage, and deprecated-alias statements under `template` when the template has them; `template.fetched` is `false` when the template can't be read, and `template.available` is `false` when IANA publishes no template for the type (`image/gif`, `text/plain`)

---

### `iana_lookup_http_status` <sub>tool</sub>

- One of `code` (100–599) or `keyword` over registered reason phrases
- Returns `class` and `state` (`assigned`, `temporary`, `obsoleted`, `unused`) with the defining reference and section; an unassigned code returns `found: false` and its `unassigned_range`

---

### `iana_lookup_http_field` <sub>tool</sub>

- One of `name` (case-insensitive) or `keyword` over names and comments; `status` filters both modes
- Returns `status` (`permanent`, `provisional`, `deprecated`, `obsoleted`), `structured_type` when one is registered, comments, and the defining reference

---

### `iana_lookup_uri_scheme` <sub>tool</sub>

- One of `scheme` (a trailing `:` or `://` is ignored) or `keyword`; `status` (`permanent`, `provisional`, `historical`) filters both modes
- Returns the description, references, `well_known_uri_support`, and `template_url` when a registration template is published

---

### `iana_lookup_pen` <sub>tool</sub>

- One of `pen` (an integer or decimal string from 0 through 4294967295, or an OID under `1.3.6.1.4.1`) or `organization` words; OIDs accept a leading dot and case-insensitive `iso.3.6.1.4.1`, `iso.org.dod.internet.private.enterprise(s)`, `SNMPv2-SMI::enterprises`, or `enterprises` prefixes
- The endpoints 0 and 4294967295 return a reserved entry. An unassigned number within the range returns a miss.
- Each entry carries its `oid` prefix and `state` (`assigned`, `reserved`, `unassigned`); whole `Reserved`, `Unassigned`, and `---none---` markers are case-insensitive. `organization_withheld: true` marks an organization line held back because it mixes in contact details
- An OID with arcs below the enterprise number echoes `requested_oid` and `sub_arcs`; those arcs are assigned by the enterprise, not IANA
- A non-enterprise OID or the bare enterprise arc fails before fetching, with guidance to discover SMI tables through `iana_search_registries` (`query: "smi"`)

---

### `iana_lookup_language_tag` <sub>tool</sub>

- One of `tag` (underscores read as hyphens) or `description`; `subtag_type` narrows description mode
- Tag mode returns `well_formed`, `valid`, `canonical_tag` (valid tags only), each part in `subtags[]`, and `issues[]`: `kind` `unknown` and `wrong_position` make a tag invalid, while `deprecated`, `variant_prefix_mismatch`, `suppress_script_redundant`, and `extension_not_validated` are advisory
- A single-subtag input lists records of other types under the same subtag in `also_registered_as`
- Canonicalization keeps variant order while deduplicating preferred-value collisions; the registered `ja-Latn-hepburn-heploc` context becomes `ja-Latn-alalc97`, preserving unrelated parts
- Extension parts add `extension` allocation (`allocated`, `unallocated`, or `unavailable`), descriptions, defining RFCs, and organization authority; `extension_source` records the copy used. Allocation does not change base validity or validate extension content. Optional allocation reads stop within 3 seconds; failure returns base analysis with retry guidance, or a stale allocation copy marked as such

---

### `iana_lookup_tld` <sub>tool</sub>

- Pass `domain` alone for a TLD or full domain name in Unicode or ASCII. Only the last label matters, so `пример.рф.` and `.xn--p1ai` select the same entry. URLs and IP addresses are invalid.
- To list up to 500 entries per page in file order, combine one or more of `keyword` (manager organization), `type` (`country-code`, `generic`, `special-use`, `test`) and `status` (`active`, `retired`, `reserved`, `eligible`).
- `found` means the export lists the label. Only `active` indicates delegation, and the lookup says nothing about registration of a full domain. Check `tlds[]` for the manager, name servers, DS records, registration URL, WHOIS server, RDAP URLs, remarks and event dates where recorded.

---

### `iana_get_rfc_status` <sub>tool</sub>

- Supply up to 1,000 nonblank `ids` as a list or delimited string. Use RFC numbers, draft names with optional revisions, BCP/STD/FYI numbers, RFC and draft filenames, or document URLs on datatracker.ietf.org, tools.ietf.org, ietf.org and rfc-editor.org. Series URLs work under rfc-editor.org/info/ and datatracker.ietf.org/doc/. URL queries and fragments are ignored.
- Citations can include brackets, sections and appendices (`[RFC9110]`, `[I-D.ietf-tls-esni]`, `RFC 8446, Sections 4.2 and 4.3`, `Sections 3–5 of RFC 9110`, `RFC 9110, Appendix A and B`). The notice names ignored locators. In a comma-separated list, `Sections 3, 4` keeps both numbers together, while `Section 3, 4` starts another document at RFC 4.
- RFC DOIs work as bare identifiers (`10.17487/RFC9110`), with a `doi:` prefix, or as HTTP or HTTPS links on `doi.org` and `dx.doi.org`. RFC Editor `/errata/rfcN` links resolve to the RFC's status. The tool does not read errata contents.
- `total_ids` counts distinct requests after equivalent spellings merge. Revision-qualified drafts remain distinct from unsuffixed drafts. Each page checks up to ten ids. `deferred_ids` previews the next ten and `deferred_count` counts the remainder. Repeat the same `ids` with `next_ids_offset` as `ids_offset`. Past-end offsets return an empty page without a fetch.
- `documents[]` includes current and as-published RFC status, stream, group, updates, series (`is_also`) and errata links. Drafts report state, IESG state, replacements and `became_rfc`. Series list member RFCs. Check `guidance` for unknown ids (`found: false`) and revisions past the latest (`found: true`).
- For an obsolete RFC, `obsoleted_by` lists immediate replacements and `current_successors` follows each branch to its end. A replacement can cover only part of the original. The server caches the complete replacement graph for 24 hours and names affected RFCs in a notice if it cannot supply the field.
- Retry `failed[]` ids separately according to `reason` and `retryable`. The whole call fails only if every id fails. The 20-request Datatracker budget covers retries, one request per RFC or series, one shared series check for RFCs, and three per draft (four with a revision suffix). Ids that do not fit get `request_limit`. Replacement chains use the remaining budget.

---

### `iana_search_registries` <sub>tool</sub>

- `query` words matched against registry titles, categories, and ids, singular and plural alike (`ethertype` finds "Ethertypes"); every word must match, `for` and `the` included; the default page has 15 entries, with a cap of 1,500 and continuation by `offset`
- Exact ids and registry ids given as words (`protocol numbers` → `protocol-numbers`) rank first, then the closest titles. Each distinct `registry_id` and `subregistry_id` pair appears once with its categories, registration procedure, defining documents, and page and XML URLs.
- A multiword miss can suggest shorter queries with match counts. Those suggestions leave `registries` empty. For top-level domains, use `iana_lookup_tld` directly.

---

### `iana_get_registry_records` <sub>tool</sub>

- Pass a `registry` id or `iana.org/assignments` URL and optionally a `subregistry`. Combine `value` (key column or the column named by `field`), `contains` (words in fields and reference ids) and `changed_since`.
- With several populated tables and none selected, filters return records for a single unambiguous table. Otherwise choose from `subregistries[]`. A filtered listing shows direct `match_count` beside unfiltered `record_count`. Zero direct matches means another column holds the value. If nothing matches, the full listing returns.
- `changed_since` includes the given day (`YYYY-MM-DD`), using the first valid stamp in `updated`, `registered`, `fields.date`, `fields.registration_date` order. Month-only stamps count from day one. The notice counts excluded undated rows. Stamps can miss changes and removed records are absent.
- `value` supports exact integers, inclusive signed decimal ranges (`a-b`, `a to b`), and strict `less than` / `greater than` bounds without precision loss. A single `0x` token also compares with decimal cells and established bare-hex columns (EtherType `type_hex`, PPP protocol `value`). IDNA and PRECIS `codepoint` columns also accept 4–6 bare hex digits (`00B7`, `U+00B7` and `0x00B7` all select MIDDLE DOT). Elsewhere bare digits stay decimal.
- Hex byte sequences preserve width across compact, comma, space, and brace forms, including TLS byte ranges and wildcards: `0x0013` matches `0x00,0x13`, while `0x13` does not. An implicit key's range-only match yields to an exact alternate-column hit by returning a miss with a `field` hint; explicit `field` selection stays authoritative
- In IANA address tables, `value` can be an IPv4 or IPv6 address or prefix. Covering blocks appear most specific first, including across pages. For example, `192.0.0.1` in `iana-ipv4-special-registry` returns both the `/29` and the enclosing `/24`. In the IPv6 multicast `variable` table, `ff02::101` and `ff05::101` resolve to the same published `FF0X` NTP assignment.
- A repeated XML element matches by individual value, and trailing footnote markers are optional. Check the notice for alternate columns or a `contains` search before treating a miss as an unregistered value. Equal fields rank first for `contains` unless an address lookup determines the order.
- Repeat the same filters to page whole records by `cursor` / `next_cursor` (pages after the first carry `offset`) within the effective `limit` (at most 1,400, default 25). Field text and metadata lists are returned whole, preserving paragraph boundaries and artwork spacing
- The first page lists directly nested tables and includes root notes in `registry_notes[]` for a sub-registry. Empty pointer tables identify the referenced registries and tools.
- `references` keeps nested citations and their distinct `section`, `appendix`, `table` and `page` locators. Exact field searches also accept earlier citation spellings. Registration templates appear as links alongside `fields.file`.
- `unknown_registry` can suggest parent registries for a sub-registry id. `non_xml_registry` retains file links and suggests related lookups for RDAP bootstrap files. Other failures include `unknown_subregistry`, `unknown_field`, `invalid_cursor` and `cursor_mismatch`.

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

IANA-specific:

- Live, keyless reads of the IANA registry files, the RFC Editor's per-RFC JSON, and the IETF Datatracker
- Registries load on first use and stay cached for 24 hours before revalidating; when a refresh fails, a cached copy up to 7 days old answers with `source.stale: true`
- `www.iana.org` and `data.iana.org` share one request queue. The RFC Editor and Datatracker each have their own. A single 45-second budget covers all retries and queue waits per call.
- Generic records keep the registry's XML element names as field names (`rec` is the Recommended column)
- Contact, designated-expert, and registrant-person fields are dropped, and email addresses in free text become `[email removed]`

Agent-friendly output:

- The server accepts aliases such as `registry_id`, `subregistry_id`, `next_cursor`, `next_offset`, and `next_ids_offset` on the corresponding tools. Supply only one spelling per input. Both schema modes advertise canonical keys, and format errors give examples of accepted formats.
- Choose one lookup mode per call (`mode_required` otherwise). Positive safe-integer `limit` values clamp to each tool’s row cap. The default is 25, or 15 for registry search. Clamped calls disclose `requested_limit` and `effective_limit` on both surfaces, including exact and empty modes. List modes (`keyword`, `organization`, `description`, TLD filters and registry search) page with `offset` and return `next_offset`, `totalCount`, `shown`, and `truncated`
- List-mode `found` describes the full match set, even on an empty past-end page; port searches require a named service after transport filtering, and PEN organization searches require an assigned entry
- `source` identifies the file, `fetched_at` and `stale`. Registry dates appear as `registry_updated` when available. The root zone uses `generated` for export time and `last_updated` on each entry.
- Typed failures with recovery hints: every tool declares `upstream_unreadable` (`index_unreadable` for search) and `pacer_shed`, which carries `retryAfter` in seconds when this server's own request queue is full

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http iana-registries-mcp-server https://iana-registries.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add iana-registries-mcp-server -- npx -y @cyanheads/iana-registries-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "iana-registries-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/iana-registries-mcp-server"]
    }
  }
}
```

No API key is required. For Docker or a source build, see [Running the server](#running-the-server).

## Agent skill

The [iana-registries-guide](./skills/iana-registries-guide/SKILL.md) chains registry assignments to their defining documents, current RFC relationships, and standards-series membership. It ships with plugin installs, npm, Docker, and the MCPB bundle, and is available over MCP to clients supporting the Skills extension.

## Configuration

Set these variables before starting the server.

| Variable | Description | Default |
|:---|:---|:---|
| `IANA_CLAMP_LIMITS` | Serve up to the tool’s row cap when a request exceeds it. Set `false` to advertise and enforce the cap during input validation. | `true` |
| `IANA_WIDEN_INPUT_SCHEMAS` | Advertise accepted spellings such as `en_US`, `Retry-After:`, digit strings, integer PENs, padded registry inputs, blank optional registry filters, and delimited RFC lists. Set `false` for clients that require the earlier normalized schema shapes. | `true` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_HTTP_HOST` | HTTP server host. | `127.0.0.1` |
| `MCP_HTTP_ENDPOINT_PATH` | HTTP route path. A missing leading slash is added. Use `MCP_PUBLIC_URL` for the public origin. | `/mcp` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_JWT_EXPECTED_AUDIENCE` | Required JWT audience. Leaving it unset accepts any audience and logs a startup warning in JWT mode. | — |
| `MCP_JWT_EXPECTED_ISSUER` | Required JWT issuer. Set alongside the expected audience. | — |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). Relative paths resolve from the server package. | `<app-root>/logs` |
| `STORAGE_PROVIDER_TYPE` | Storage backend: `in-memory`, `filesystem`, `supabase`, `cloudflare-kv/r2/d1`. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | Opt in to daily usage reports. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of framework overrides.

### Usage reports

Usage reports are **off by default**. To opt in, set `MCP_USAGE_REPORTING=true`. Any `DO_NOT_TRACK` value other than `0`, `false`, `no`, or `off` keeps reports disabled.

When enabled, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown. It includes tool-call counts, failure types, latency, server and runtime versions, OS, and CPU architecture. A keyed hash of a random ID identifies the install. Reports never include argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Prerequisites

- [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).
- No API key or account: IANA, the RFC Editor, and the IETF Datatracker are all keyless.

### Installation

1. **Clone the repository:**

```sh
git clone https://github.com/cyanheads/iana-registries-mcp-server.git
```

2. **Navigate into the directory:**

```sh
cd iana-registries-mcp-server
```

3. **Install dependencies:**

```sh
bun install
```

4. **Configure environment (optional):**

```sh
cp .env.example .env
# the server needs no variables of its own; edit framework overrides as needed
```

### Docker and HTTP

Run the published image:

```json
{
  "mcpServers": {
    "iana-registries-mcp-server": {
      "type": "stdio",
      "command": "docker",
      "args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/iana-registries-mcp-server:latest"]
    }
  }
}
```

For Streamable HTTP, set the transport and start the server:

```sh
MCP_TRANSPORT_TYPE=http MCP_HTTP_PORT=3010 bunx @cyanheads/iana-registries-mcp-server
# Server listens at http://localhost:3010/mcp
```


### Local development

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point: registers the tools and starts and stops the services. |
| `src/mcp-server/tools/definitions` | Tool definitions (`*.tool.ts`), eleven tools. |
| `src/mcp-server/tools/shared` | Schemas, paging, notices, citation parsing, table selection, record matching and Markdown helpers. |
| `src/services/upstream` | Paced, budgeted HTTP client for www.iana.org, data.iana.org, rfc-editor.org, and datatracker.ietf.org. |
| `src/services/registry` | Registry cache and parsers: XML registries, the root zone export, the PEN list, language subtag and extension registries, the protocol index and its ranked search, BCP 47 tag analysis, and personal-data scrubbing. |
| `src/services/media-template` | Media type registration template reader. |
| `src/services/ietf` | RFC Editor and Datatracker document status and RFC replacement chains. |
| `tests/` | Unit and tool tests, mirroring the `src/` structure. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging; registry text is third-party, so `format()` renders it through the `quote()` and `inline()` helpers
- Register new tools in the barrel at `src/mcp-server/tools/definitions/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.

The [IANA and IETF Trust CC0 1.0 dedication](https://www.iana.org/help/licensing-terms) covers the protocol registries. It excludes RFC documents and does not cover the [Root Zone Database export](https://data.iana.org/TLD/v1/tlds.json). The server returns RFC metadata only. This project is independent of IANA, the IETF, and the RFC Editor.
