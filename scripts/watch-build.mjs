// Rebuilds .output/gcal-bulk on every change, for an unpacked install whose
// popup Reload button picks the new build up. The alternative to `wxt` dev
// mode (hivemind), whose MV3 content script only exists while its dev server
// runs and the extension is connected to it; this build has it in the
// manifest and needs no server.
//   node scripts/watch-build.mjs    (or `npm run watch`)
import { spawn } from 'node:child_process';
import { watch } from 'node:fs';

const WATCHED = ['entrypoints', 'utils', 'assets', 'wxt.config.ts'];
const DEBOUNCE_MS = 200;

let running = false;
let again = false;
let timer;

function build() {
  if (running) {
    again = true;
    return;
  }
  running = true;
  const started = Date.now();
  const child = spawn('./node_modules/.bin/wxt', ['build'], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  child.on('exit', (code) => {
    running = false;
    console.log(
      code === 0
        ? `built in ${Date.now() - started} ms: click "Reload extension and Calendar" in the popup`
        : `build failed (exit ${code})`,
    );
    if (again) {
      again = false;
      build();
    }
  });
}

for (const path of WATCHED) {
  watch(path, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(build, DEBOUNCE_MS);
  });
}
build();
