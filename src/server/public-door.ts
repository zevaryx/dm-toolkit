/** What the public listener lets through. A path that is not named here needs a sign-in. */

export type PublicAnswer = 'pass' | 'signed-out' | 'home-only' | 'not-found';

/** The pages of the table and the phones, which must use the home network. */
const HOME_PAGES = ['/table', '/play'];
/** Without a sign-in: what the sign-in page needs. */
const OPEN_READS = ['/', '/web/dm.js', '/web/dm.css', '/api/session'];
const OPEN_POSTS = ['/api/join', '/api/signout', '/api/setup'];
/** For tables and phones only. The DM page uses none of them. */
const NOT_FOR_DM = ['/api/table', '/api/play'];
const NOT_FOR_DM_UNDER = ['/web/table.', '/web/phone.', '/tiles/', '/handout/'];

export const HOME_ONLY_PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>This works only at home</title>
<h1>This works only at home</h1>
<p>The table display and player phones must use the home network.</p>
<p>Players: join the home Wi-Fi, then scan the DM's code.</p>
</html>
`;

/** `path` is the raw path that the routes compare, never a decoded one. */
export function publicAnswer({ method, path, signedIn }: {
  method: string; path: string; signedIn: boolean;
}): PublicAnswer {
  if (HOME_PAGES.includes(path)) return 'home-only';
  if ((method === 'GET' || method === 'HEAD') && OPEN_READS.includes(path)) return 'pass';
  if (method === 'POST' && OPEN_POSTS.includes(path)) return 'pass';
  if (!signedIn) return 'signed-out';
  if (NOT_FOR_DM.includes(path) || NOT_FOR_DM_UNDER.some((start) => path.startsWith(start))) return 'not-found';
  return 'pass';
}
