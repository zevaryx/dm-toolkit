/**
 * Limits what callers of the public door who are not signed in may keep open. To the connection
 * limit they all look alike, since each one comes from the proxy, so without this a single stranger
 * could use up the DM's connections with requests that never end.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { limitKey } from './network.ts';

const MAX_PER_CALLER = 10;
/** Half of the connections, so that the rest are always free for the DM. */
const MAX_IN_TOTAL = 100;
/** For a request and its answer together, however slowly the caller reads. */
const MAX_TIME_MS = 60_000;

/**
 * Counts the request until its answer is done. False if there are too many: then it has been
 * refused, and its connection closes at once.
 */
export type GuestLimit = (req: IncomingMessage, res: ServerResponse, address: string) => boolean;

function turnAway(req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(503, {
    'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Retry-After': '1', Connection: 'close',
  });
  req.resume();
  // A body that came along with the headers is read by then, so its sender can read the answer. One that
  // is still on its way is not waited for, or refusing would cost as many connections as serving.
  setImmediate(() => res.end('{"error":"busy"}'));
}

export function createGuestLimit(): GuestLimit {
  const open = new Map<string, number>();
  let total = 0;
  return (req, res, address) => {
    const { socket } = req;
    // Whatever was answered, a body that never ends must not keep the connection.
    res.once('finish', () => {
      if (!req.complete) socket.destroySoon();
    });
    const key = limitKey(address);
    const count = open.get(key) ?? 0;
    if (count >= MAX_PER_CALLER || total >= MAX_IN_TOTAL) {
      turnAway(req, res);
      return false;
    }
    open.set(key, count + 1);
    total += 1;
    const timer = setTimeout(() => socket.destroy(), MAX_TIME_MS).unref();
    res.once('close', () => {
      clearTimeout(timer);
      total -= 1;
      const left = (open.get(key) ?? 1) - 1;
      if (left > 0) open.set(key, left);
      else open.delete(key);
    });
    return true;
  };
}
