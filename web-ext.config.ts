import { defineWebExtConfig } from 'wxt';

// `npm run dev` opens no browser: load .output/gcal-bulk-dev unpacked in your
// own Chrome profile once, and the dev build reloads itself there on every
// save, signed in as you.
export default defineWebExtConfig({
  disabled: true,
});
