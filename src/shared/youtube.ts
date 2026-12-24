const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const LONG_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
const ID_PATH = /^\/(?:embed|shorts|live)\/([^/]+)\/?$/;

/** The 11-character video id from a youtube.com or youtu.be link, or null. */
export function parseYouTubeId(url: string): string | null {
  const text = url.trim();
  // People often paste links without the scheme.
  const parsed = URL.parse(text.includes('://') ? text : `https://${text}`);
  if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) return null;

  let id: string | null | undefined = null;
  if (parsed.hostname === 'youtu.be') {
    id = /^\/([^/]+)\/?$/.exec(parsed.pathname)?.[1];
  } else if (LONG_HOSTS.has(parsed.hostname)) {
    id = parsed.pathname === '/watch'
      ? parsed.searchParams.get('v')
      : ID_PATH.exec(parsed.pathname)?.[1];
  }
  return id && VIDEO_ID.test(id) ? id : null;
}
