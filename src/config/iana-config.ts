/**
 * @fileoverview Startup settings shared by schema generation and tool handlers.
 * @module config/iana-config
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const Settings = z.object({
  clampLimits: z.stringbool().default(true),
  widenInputSchemas: z.stringbool().default(true),
});

let config: z.infer<typeof Settings> | undefined;

/** Reads the settings before tool definitions build their schemas. */
export function getIanaConfig() {
  config ??= parseEnvConfig(Settings, {
    clampLimits: 'IANA_CLAMP_LIMITS',
    widenInputSchemas: 'IANA_WIDEN_INPUT_SCHEMAS',
  });
  return config;
}
