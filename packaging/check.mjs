/** Prints the version if this package works on this computer. The installers run it before they switch. */
import { readFile } from 'node:fs/promises';

try {
  const { version } = JSON.parse(await readFile(new URL('package.json', import.meta.url), 'utf8'));
  await import('./src/server/app.ts');

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t (n INTEGER) STRICT; INSERT INTO t VALUES (1)');
  if (db.prepare('SELECT n FROM t').get()?.n !== 1) throw new Error('The database does not work.');
  db.close();

  const { default: sharp } = await import('sharp');
  const blank = { width: 8, height: 8, channels: 3, background: '#808080' };
  const jpeg = await sharp({ create: blank }).jpeg().toBuffer();
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('Pictures do not work.');

  console.log(version);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
