/** Sockets on a real session, whose callers can have any address and whose clock can be moved. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { createAuth } from '../../src/server/auth.ts';
import type { Db } from '../../src/server/db.ts';
import { createSession } from '../../src/server/session.ts';
import type { Session } from '../../src/server/session.ts';
import { createSetup } from '../../src/server/setup.ts';
import { createSockets, serverNow } from '../../src/server/sockets.ts';
import type { Sockets } from '../../src/server/sockets.ts';
import { createSoundFiles } from '../../src/server/sound-files.ts';
import { createTiles } from '../../src/server/tiles.ts';
import { firstCampaign } from './campaign-rig.ts';
import { fakeImages } from './fake-images.ts';
import { CODE, tempDir, testPhones, testPrep } from './helpers.ts';

export const PHONE = '192.168.1.31';
export const OWN = '127.0.0.1';

export interface Rig {
  port: number; cookie: string; session: Session; db: Db; sockets: Sockets;
  /** Where the next connections seem to come from. */
  from: string;
  /** Moves the server's clock forward. */
  skip(ms: number): void;
}

/** `tlsOn`: there is an HTTPS server too. Connections still come over plain HTTP. */
export async function rig(t: TestContext, { tlsOn = false } = {}): Promise<Rig> {
  const auth = createAuth(CODE, null);
  const joined = auth.join({ address: 'x', own: true, code: CODE, remember: true, secure: false });
  assert.ok(joined.ok);
  const dataDir = join(await tempDir(t), 'data');
  const db = await firstCampaign(dataDir, { col: 1, row: 1 });
  const images = fakeImages(dataDir);
  const session = createSession({
    db, images, phones: testPhones(), ...testPrep(), soundFiles: createSoundFiles(dataDir, dataDir), checkVideo: async () => 'ok', now: serverNow,
    tiles: createTiles(images), joinCode: CODE, tableUrl: () => '', starterFile: (id) => id,
    log: () => undefined, onStorageLost: () => undefined,
    setup: createSetup({
      state: { fit: null, lastTest: null, textBothSides: true }, saveSoon: () => undefined, saveNow: () => Promise.resolve(),
    }),
  });
  const sockets = createSockets({ session, auth, build: 'b', tlsOn, log: () => undefined });
  const server = createServer();
  let skipped = 0;
  const realNow = performance.now.bind(performance);
  t.mock.method(performance, 'now', () => realNow() + skipped);
  const r: Rig = {
    session, db, sockets, port: 0, cookie: joined.cookie.split(';')[0] ?? '', from: PHONE,
    skip: (ms) => { skipped += ms; },
  };
  server.on('upgrade', (req, socket, head) => {
    Object.defineProperty(req.socket, 'remoteAddress', { value: r.from });
    sockets.upgrade(req, socket, head, false);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  r.port = address.port;
  t.after(async () => {
    sockets.close();
    await session.close();
    server.close();
    server.closeAllConnections();
    db.close();
  });
  return r;
}
