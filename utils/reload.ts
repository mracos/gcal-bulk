// The popup's Reload tells the Calendar tabs it is about to reload the
// extension. Each tab then waits for its own content script to lose the
// extension (the old copy goes stale on reload) and reloads the page, which
// comes back with the new one. No background stays up to do it afterwards:
// an MV3 service worker only starts when an event wakes it.
export const RELOADING = 'gcal-bulk:reloading';

const CHECK_EVERY_MS = 100;

// The old copy notices the extension leave before the new one is back, and a
// page reloaded in that gap comes back with no content script at all. Nothing
// left in the old copy can see the new one arrive, so it waits this long.
export const SETTLE_MS = 1000;

// True while this content script's extension is still there to talk to.
export function extensionAlive(runtime: () => { id?: string } | undefined): boolean {
  try {
    return Boolean(runtime()?.id);
  } catch {
    return false; // "Extension context invalidated" throws on access
  }
}

export function reloadWhenExtensionGoes(
  runtime: () => { id?: string } | undefined,
  reloadPage: () => void,
  settleMs = SETTLE_MS,
): void {
  const timer = setInterval(() => {
    if (extensionAlive(runtime)) return;
    clearInterval(timer);
    setTimeout(reloadPage, settleMs);
  }, CHECK_EVERY_MS);
}
