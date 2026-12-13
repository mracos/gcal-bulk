import { defineConfig } from 'wxt';

const DEV_PORT = 3000;

// No OAuth: the content script signs Google calls with the calendar tab's own
// session (docs/adrs/0001-api-first-bulk-actions.md). Chrome only for now, as
// Safari answered the Tasks spike with 403s.
export default defineConfig({
  // .output/gcal-bulk and .output/gcal-bulk-dev, named after the extension
  // rather than WXT's <browser>-mv<version>; Chrome is the only target.
  outDirTemplate: 'gcal-bulk{{modeSuffix}}',
  // dev-fallback lists the content script in the dev manifest too, so the dev
  // build keeps working on Calendar with the dev server stopped.
  modules: ['@wxt-dev/auto-icons', 'wxt-module-dev-fallback'],
  autoIcons: {
    baseIconPath: 'assets/icon.svg',
    developmentIndicator: false,
  },
  manifest: {
    name: 'GCal Bulk',
    description: 'Bulk actions for Google Calendar and Tasks.',
  },
  // The dev build loads its popup and registers its content script through
  // the dev server, so the extension must reach it at one unambiguous
  // address: "localhost" can bind ::1 while Chrome dials 127.0.0.1, or the
  // reverse. Same address on both ends, and a fixed port, since the origin is
  // baked into the build.
  dev: {
    server: {
      host: '127.0.0.1',
      port: DEV_PORT,
      strictPort: true,
      origin: `http://127.0.0.1:${DEV_PORT}`,
    },
  },
  // Vite only serves its default CORS to http(s) localhost origins; the dev
  // popup asks from chrome-extension://, and got refused without this.
  vite: () => ({ server: { cors: { origin: /^chrome-extension:\/\// } } }),
});
