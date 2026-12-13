// Signs requests with the session calendar.google.com already has, the way
// Google's own web clients do. See docs/adrs/0001-api-first-bulk-actions.md.

// Public key Google uses for embedded calendars; works for Calendar when the
// page's own key cannot be found.
export const EMBED_KEY = 'AIzaSyBNlYH01_9Hc5S1J9vuFmu2nUqBZJNAXxs';

export function readSapisid(cookie: string): string | undefined {
  return cookie.match(/(?:^|; )(?:SAPISID|__Secure-3PAPISID)=([^;]+)/)?.[1];
}

export async function sapisidHash(
  sapisid: string,
  origin: string,
  nowSeconds: number,
): Promise<string> {
  const message = new TextEncoder().encode(`${nowSeconds} ${sapisid} ${origin}`);
  const digest = await crypto.subtle.digest('SHA-1', message);
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `SAPISIDHASH ${nowSeconds}_${hex}`;
}

export type PageContext = {
  userId: string;
  // e.g. calendar.web_20261106.05_p0; Tasks' Sync wants it as the client id.
  buildLabel: string;
  // Every API key on the page, plus the embed key. Only some are enabled for
  // Calendar, so pickKey tries them in order.
  keyCandidates: string[];
};

// Reads the page's HTML rather than its globals: a content script runs in an
// isolated world and cannot see window.WIZ_global_data, but can see the
// inline script that defines it.
export function readPageContext(html: string): PageContext {
  const userId = html.match(/"CTox0e":"(\d+)"/)?.[1];
  if (!userId) throw new Error('Google user id not found on the page (WIZ_global_data.CTox0e)');

  const buildLabel = html.match(/calendar\.web_[0-9a-z._]+/)?.[0];
  if (!buildLabel) throw new Error('Calendar build label not found on the page');

  const pageKeys = html.match(/AIza[0-9A-Za-z_-]{35}/g) ?? [];
  return { userId, buildLabel, keyCandidates: [...new Set([...pageKeys, EMBED_KEY])] };
}

export async function pickKey(
  candidates: string[],
  works: (key: string) => Promise<boolean>,
): Promise<string> {
  for (const key of candidates) {
    if (await works(key)) return key;
  }
  throw new Error(`None of the ${candidates.length} API keys on the page was accepted`);
}

// Headers that make a request count as this tab's signed-in user.
export async function sessionHeaders(
  cookie: string,
  origin: string,
  nowMs: number,
): Promise<Record<string, string>> {
  const sapisid = readSapisid(cookie);
  if (!sapisid) throw new Error('Not signed in to Google in this tab (no SAPISID cookie)');
  return {
    Authorization: await sapisidHash(sapisid, origin, Math.floor(nowMs / 1000)),
    'X-Goog-AuthUser': '0',
  };
}
