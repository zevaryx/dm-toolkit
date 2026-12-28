/** The real app in a process of its own, so that a test can kill it. Arguments: data folder, built pages, port. */
import { createApp } from '../../src/server/app.ts';
import { allowTable } from '../server/helpers.ts';
import { CODE, skipWelcome } from './real-helpers.ts';

const [dataDir = '', webDir = '', port = '0'] = process.argv.slice(2);
await allowTable(dataDir);
await skipWelcome(dataDir);
const app = await createApp({
  port: Number(port), host: '127.0.0.1', joinCode: CODE, dataDir, webDir, log: () => undefined,
});
process.stdout.write(`${app.port}\n`);
