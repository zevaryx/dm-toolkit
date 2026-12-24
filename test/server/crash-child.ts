/**
 * Programs that a test kills. `app <dir>` runs the app on a free port and prints it. `restore
 * <dir> <step>` kills itself after that step of a restore, from inside the running app's database.
 * `offline <dir> <step>` does the same for the flag.
 */
import { join } from 'node:path';
import { createApp } from '../../src/server/app.ts';
import { openDb, restoreOffline } from '../../src/server/db.ts';
import type { RestoreStep } from '../../src/server/db.ts';
import { fakeImages } from './fake-images.ts';
import { CODE } from './helpers.ts';

const [mode, root = '', stopAt] = process.argv.slice(2);
const dataDir = join(root, 'data');

function onStep(step: RestoreStep): void {
  if (step !== stopAt) return;
  process.kill(process.pid, 'SIGKILL');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); // nothing more may run
}

const log = (): void => undefined;
if (mode === 'app') {
  const images = fakeImages(dataDir);
  if (stopAt === 'cut') {
    const cut = images.cut;
    images.cut = async (picture, grid) => {
      const result = await cut(picture, grid);
      if (grid.cols === 20) process.kill(process.pid, 'SIGKILL');
      return result;
    };
  }
  const app = await createApp({
    port: 0, host: '127.0.0.1', joinCode: CODE, dataDir, images, log,
    webDir: join(root, 'dist', 'web'), assetsDir: join(root, 'assets'),
  });
  process.stdout.write(`${app.port}\n`);
} else if (mode === 'restore') {
  const { db } = await openDb({ dataDir, log, onRestoreStep: onStep });
  await db.restore(db.backups().find((b) => b.reason === 'made-by-you')?.id ?? '');
  db.close();
} else {
  await restoreOffline(dataDir, 'latest', { onStep });
}
