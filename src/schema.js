// @ts-check
// The JSON Schema of the config file, generated from the settings registry (src/settings.js). The committed copy
// in schema/v1.json is published with the npm package and on the docs site; test/config.test.js checks that it
// matches this output, as test/settings.test.js does for --help.
import { SETTINGS, CONFIG_KEYS } from './settings.js';
import { facts } from './runtime.js';
import { PRESETS, presetId } from './presets/index.js';

const SCHEMA_ID = 'https://mydevil-deploy.hebda.dev/schema/v1.json';

/**
 * @returns {Record<string, unknown>}
 */
function configSchema() {
  /** @type {Record<string, unknown>} */
  const settings = {};
  for (const s of SETTINGS) {
    if (!CONFIG_KEYS.has(s.name)) continue;
    const type =
      s.type === 'boolean' ? { type: 'boolean' }
        : s.type === 'list' ? { type: 'array', items: { type: 'string' } }
        : s.integer ? { anyOf: [{ type: 'integer', ...s.integer }, { type: 'string', pattern: '^[0-9]*$' }] }
        : s.values?.includes('true') ? { type: ['string', 'boolean'], enum: [...s.values, true, false] }
        : s.values ? { type: 'string', enum: [...s.values] }
        : { type: 'string' };
    settings[s.name] = { ...type, description: s.action.description };
  }
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: SCHEMA_ID,
    title: 'mydevil-deploy configuration',
    description: 'Settings of mydevil-deploy (https://mydevil-deploy.hebda.dev/config.html). Never put secrets here.',
    type: 'object',
    properties: {
      $schema: { type: 'string' },
      ...settings,
      preset: {
        description: 'Settings for a common kind of site, as name@version (https://mydevil-deploy.hebda.dev/presets.html). Settings in this file override it. Top level only.',
        type: 'string',
        enum: PRESETS.map(presetId),
      },
      runtime: {
        description: 'Language versions on DevilWEB servers, used by the placeholders {node}, {npm}, {npx}, {php}, {composer}, {python} and {pip} in the commands. Top level only.',
        type: 'object',
        properties: Object.fromEntries(
          Object.entries(facts().runtimes).map(([name, f]) => [name, { type: 'string', enum: f.versions }]),
        ),
        additionalProperties: false,
      },
      environments: {
        description: 'Named environments; each overrides settings of the top level. With several, choose one with --env (env in the action).',
        type: 'object',
        minProperties: 1,
        propertyNames: { pattern: '^[a-z0-9][a-z0-9_-]{0,31}$' },
        additionalProperties: { type: 'object', properties: settings, additionalProperties: false },
      },
    },
    additionalProperties: false,
  };
}

/** The schema as the text of schema/v1.json. */
function configSchemaText() {
  return `${JSON.stringify(configSchema(), null, 2)}\n`;
}

export { SCHEMA_ID, configSchema, configSchemaText };
