/** Test pictures, and a server with only the HTTP part of the app. */
import { once } from 'node:events';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import type { ClientRequest, IncomingHttpHeaders, IncomingMessage, ServerOptions } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import sharp from 'sharp';
import type { Sharp } from 'sharp';
import { createAuth } from '../../src/server/auth.ts';
import { SERVER_TIMEOUTS, createHttp } from '../../src/server/http.ts';
import type { HttpOptions } from '../../src/server/http.ts';
import type { Grid } from '../../src/shared/protocol.ts';

export type Colour = readonly [number, number, number];

export async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dmtk-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Every file under `dir`, as paths from it. */
export async function filesIn(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((e) => !e.isDirectory())
    .map((e) => join(e.parentPath, e.name).slice(dir.length + 1)).sort();
}

export function paint(w: number, h: number, colourAt: (x: number, y: number) => Colour): Sharp {
  const data = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) data.set(colourAt(x, y), (y * w + x) * 3);
  }
  return sharp(data, { raw: { width: w, height: h, channels: 3 } });
}

/** The square that holds this pixel's centre. Written apart from the code under test. */
export function squareOf(grid: Grid, x: number, y: number): { col: number; row: number } {
  return {
    col: Math.floor((x + 0.5 - grid.x0) / grid.cellW),
    row: Math.floor((y + 0.5 - grid.y0) / grid.cellH),
  };
}

export async function writeIn(dir: string, name: string, data: Buffer | string): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, data);
  return path;
}

export const CODE = '918273';

export interface TestServer { port: number; cookie: string; origin: string; lines: string[] }

/** `cookie` is that of a signed-in DM. */
export async function startServer(
  t: TestContext, o: Pick<HttpOptions, 'pictures'> & Partial<HttpOptions>, options: ServerOptions = SERVER_TIMEOUTS,
): Promise<TestServer> {
  const auth = o.auth ?? createAuth(CODE, null);
  const lines: string[] = [];
  const http = createHttp({
    files: new Map(), auth, saveDevices: async () => undefined, closeDevice: () => undefined,
    tlsPort: () => null, log: (line) => lines.push(line), ...o,
  });
  const server = createServer(options, (req, res) => http.handle(req, res, false));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const joined = auth.join({ address: '127.0.0.1', own: true, code: CODE, remember: false, secure: false });
  if (!joined.ok) throw new Error('could not join');
  const { port } = server.address() as AddressInfo;
  return { port, lines, cookie: joined.cookie.split(';')[0] ?? '', origin: `http://127.0.0.1:${port}` };
}

export interface Reply { status: number; headers: IncomingHttpHeaders; body: Buffer }

export async function readReply(req: ClientRequest): Promise<Reply> {
  const [res]: IncomingMessage[] = await once(req, 'response');
  if (!res) throw new Error('no response');
  const chunks: Buffer[] = [];
  for await (const chunk of res) chunks.push(chunk);
  return { status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) };
}

export interface SendOptions { headers?: Record<string, string>; body?: Buffer | string; from?: string }

export function send(port: number, method: string, path: string, o: SendOptions = {}): Promise<Reply> {
  const req = request({
    host: '127.0.0.1', port, method, path, headers: o.headers, localAddress: o.from, agent: false,
  });
  req.end(o.body);
  return readReply(req);
}

/** An upload that is still open. */
export function openUpload(
  server: TestServer, headers: Record<string, string | number> = {}, name = 'Cave', from?: string,
): ClientRequest {
  const req = request({
    host: '127.0.0.1', port: server.port, method: 'POST', agent: false, localAddress: from,
    path: `/api/maps?name=${encodeURIComponent(name)}`,
    headers: { origin: server.origin, cookie: server.cookie, ...headers },
  });
  req.on('error', () => undefined);
  return req;
}

export function upload(
  server: TestServer, body: Buffer | string, headers: Record<string, string | number> = {}, name?: string,
): Promise<Reply> {
  const req = openUpload(server, headers, name);
  req.end(body);
  return readReply(req);
}

export async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const end = Date.now() + 5000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
