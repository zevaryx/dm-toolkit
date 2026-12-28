/**
 * A program that a test kills. `<data folder> <campaign file> <step>`: imports the file and kills
 * itself after that step, or after so many percent of its files.
 */
import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCampaignImports } from '../../src/server/campaign-import.ts';
import { openDb } from '../../src/server/db.ts';
import { createImages } from '../../src/server/images.ts';
import { createSoundFiles } from '../../src/server/sound-files.ts';

const [dataDir = '', file = '', stopAt = ''] = process.argv.slice(2);
function die(): void {
  process.kill(process.pid, 'SIGKILL');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); // nothing more may run
}
const log = (): void => undefined;
const { db } = await openDb({ dataDir, log, onRestoreStep: (step) => (step === stopAt ? die() : undefined) });
const images = createImages(dataDir);
const soundFiles = createSoundFiles(dataDir, dataDir);
await soundFiles.look();
const imports = createCampaignImports({ dataDir, db, images, soundFiles, log });
const path = join(dataDir, 'tmp', 'x.upload');
await copyFile(file, path);
const { importId } = await imports.take(path, new AbortController().signal);
if (stopAt === 'waiting') die();
await imports.replace(importId, (percent) => (percent >= Number(stopAt) ? die() : undefined));
