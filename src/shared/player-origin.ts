/**
 * The page around YouTube's player is served on the port next to the app's own. IPv6 hosts are not
 * supported, because the app refuses them.
 */

/**
 * The origin one port up (from a page of the app) or down (from the player page). `host` is as in a
 * Host header and must already be checked.
 */
export function originAt(protocol: string, host: string, step: 1 | -1): string {
  const url = new URL(`${protocol}//${host}`);
  const standard = url.protocol === 'https:' ? 443 : 80;
  url.port = String(Number(url.port || standard) + step);
  return url.origin;
}
