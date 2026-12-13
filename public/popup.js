// The popup's Reload button, as a plain script copied into the extension
// as-is (public/), so it also works in the dev build with the dev server off.
// Only unpacked installs show it: it reloads the extension from its folder
// and tells the open Calendar tabs, which reload themselves once it is gone.
// The message must match RELOADING in utils/reload.ts (a test checks it).
const RELOADING = 'gcal-bulk:reloading';
const reload = document.getElementById('reload');

chrome.management.getSelf().then((self) => {
  reload.hidden = self.installType !== 'development';
});

reload.addEventListener('click', async () => {
  // Only tabs running our content script answer; the rest reject, which is fine.
  const tabs = await chrome.tabs.query({});
  await Promise.allSettled(
    tabs.flatMap((tab) =>
      tab.id === undefined ? [] : [chrome.tabs.sendMessage(tab.id, { type: RELOADING })],
    ),
  );
  chrome.runtime.reload();
});
