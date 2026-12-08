// @ts-check
// node@1: a Node.js application (a "nodejs" website); dependencies are installed on the server with the npm of
// the chosen Node.js version, then devil restarts the app. Frozen (D16).
import { definePreset } from './define.js';

export default definePreset({
  name: 'node',
  version: 1,
  site_type: 'nodejs',
  runtime: { node: '24' },
  settings: {
    exclude: ['.github/', 'node_modules/'],
    prepare_command: '{npm} ci --omit=dev',
  },
  detect: (p) => typeof p.pkg()?.scripts?.start === 'string' && !p.exists('composer.json'),
  notes: {
    en: 'Choose the same Node.js version in the DevilWEB panel as runtime.node; node_modules/ is installed on the server.',
    pl: 'W panelu DevilWEB wybierz tę samą wersję Node.js co w runtime.node; node_modules/ jest instalowany na serwerze.',
  },
});
