/** Command line: flags, terminal text and exit codes. */
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createApp } from './app.ts';
import type { AppOptions } from './app.ts';
import { restoreOffline } from './db.ts';
import { lanAddresses } from './network.ts';
import { forgetSeenOffline, messageOf } from './store.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DEFAULT_PORT = 3000;
const TLS_PORT_OFFSET = 443;
/** The page around YouTube's player is on the port after each of the others. */
const MAX_PORT = 65535 - 1;
/** Far enough to miss all ports of another copy of the app. */
const NEXT_TRY = 10;

const HELP = `D&D DM Toolkit

Usage: npm start -- [options]

  -p, --port <number>  Port to use (default ${DEFAULT_PORT})
      --cert <file>    Certificate for HTTPS. Needs --key.
      --key <file>     Private key for HTTPS. Needs --cert.
      --restore <name> Go back to a backup, then stop. Use latest, or a file name
                       from data/backups. The current data is kept as a backup.
  -h, --help           Show this help
  -v, --version        Show the version

HTTPS uses the port plus ${TLS_PORT_OFFSET}, which is ${DEFAULT_PORT + TLS_PORT_OFFSET} by default.
YouTube videos need the port after each of these: ${DEFAULT_PORT + 1}, and ${DEFAULT_PORT + TLS_PORT_OFFSET + 1} with HTTPS.`;

export interface BannerInfo {
  port: number; tlsPort: number | null; joinCode: string;
  /** Best first. */
  addresses: readonly string[];
  platform: NodeJS.Platform;
}

export function banner({ port, tlsPort, joinCode, addresses, platform }: BannerInfo): string {
  const phoneUrl = (address: string): string =>
    tlsPort === null ? `http://${address}:${port}` : `https://${address}:${tlsPort}`;
  const [address, ...others] = addresses;
  const lines = [
    'D&D DM Toolkit is running.',
    '',
    `DM screen (laptop, this computer):  http://localhost:${port}`,
  ];
  if (address === undefined) {
    lines.push(
      '',
      'No Wi-Fi or network found. Only this computer can connect. Connect to Wi-Fi, then start the app again.',
    );
  } else {
    lines.push(
      `DM screen (phone, same Wi-Fi):      ${phoneUrl(address)}`,
      `Table display (projector):          http://${address}:${port}/table`,
    );
    if (others.length > 0) lines.push(`If phones cannot connect, try: ${others.map(phoneUrl).join('  ')}`);
  }
  if (platform === 'win32') lines.push('If Windows asks, allow access on private networks.');
  lines.push(
    '',
    `Join code: ${joinCode.slice(0, 3)} ${joinCode.slice(3)}`,
    '',
    'Keep this window open. Press Ctrl+C to stop.',
    '',
  );
  return lines.join('\n');
}

type Flags =
  | { show: 'help' }
  | { show: 'version' }
  | { show: 'restore'; which: string }
  | { show: null; port: number; tls: { cert: string; key: string } | null };

/** Throws an Error with a message for the user. */
export function readFlags(args: string[]): Flags {
  const { values } = parseArgs({
    args,
    options: {
      port: { type: 'string', short: 'p' },
      cert: { type: 'string' },
      key: { type: 'string' },
      restore: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.help) return { show: 'help' };
  if (values.version) return { show: 'version' };
  if (values.restore !== undefined) return { show: 'restore', which: values.restore };
  const { cert, key } = values;
  if ((cert === undefined) !== (key === undefined)) throw new Error('Use --cert and --key together.');
  const tls = cert !== undefined && key !== undefined ? { cert, key } : null;
  const max = tls ? MAX_PORT - TLS_PORT_OFFSET : MAX_PORT;
  const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
  if (!/^\d+$/.test(values.port ?? '0') || port < 1 || port > max) {
    throw new Error(`The port must be a number from 1 to ${max}.`);
  }
  return { show: null, port, tls };
}

async function readTlsFile(flag: string, path: string): Promise<Buffer> {
  try {
    return await readFile(path);
  } catch (error) {
    throw new Error(`Cannot read the ${flag} file: ${messageOf(error)}`, { cause: error });
  }
}

async function readVersion(): Promise<string> {
  const info: unknown = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  return typeof info === 'object' && info !== null && 'version' in info ? String(info.version) : 'unknown';
}

function startError(error: unknown, basePort: number, tlsOn: boolean): string {
  if (error instanceof Error && 'code' in error) {
    const port = 'port' in error && typeof error.port === 'number' ? error.port : basePort;
    const next = basePort + NEXT_TRY <= MAX_PORT - TLS_PORT_OFFSET ? basePort + NEXT_TRY : DEFAULT_PORT;
    if (error.code === 'EADDRINUSE') {
      const tlsPort = basePort + TLS_PORT_OFFSET;
      const needed = tlsOn ? `${basePort}, ${basePort + 1}, ${tlsPort} and ${tlsPort + 1}`
        : `${basePort} and ${basePort + 1}`;
      return `The app needs ports ${needed}. Port ${port} is already in use. ` +
        'The app may already be open in another window. ' +
        `Close it, or start with --port ${next}.`;
    }
    if (error.code === 'EACCES' && 'port' in error) {
      return `This computer does not allow the app to use port ${port}. Start with --port ${DEFAULT_PORT}.`;
    }
  }
  return messageOf(error);
}

async function main(): Promise<void> {
  const flags = readFlags(process.argv.slice(2));
  if (flags.show === 'help') return console.log(HELP);
  if (flags.show === 'version') return console.log(await readVersion());

  const dataDir = join(ROOT, 'data');
  if (flags.show === 'restore') {
    const log = (line: string): void => console.log(line);
    await restoreOffline(dataDir, flags.which, { log });
    // The backup is in place whatever comes of this.
    await forgetSeenOffline(dataDir, log).catch((error: unknown) => log(messageOf(error)));
    return console.log('Backup restored. Start the app with: npm start');
  }

  const options: AppOptions = {
    port: flags.port, dataDir, log: (line) => console.log(line),
    onFatal(error) {
      console.error(messageOf(error));
      process.exit(1);
    },
  };
  if (flags.tls) {
    options.tls = {
      cert: await readTlsFile('--cert', flags.tls.cert),
      key: await readTlsFile('--key', flags.tls.key),
      port: flags.port + TLS_PORT_OFFSET,
    };
  }
  const app = await createApp(options).catch((error: unknown) => {
    throw new Error(startError(error, flags.port, flags.tls !== null), { cause: error });
  });

  let stopping = false;
  const stop = (): void => {
    // Under npm, one Ctrl+C can arrive twice.
    if (stopping) return;
    stopping = true;
    app.close().then(
      () => process.exit(0),
      (error: unknown) => {
        console.error(messageOf(error));
        process.exit(1);
      },
    );
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, stop);

  console.log(banner({
    port: app.port, tlsPort: app.tlsPort, joinCode: app.joinCode,
    addresses: lanAddresses(), platform: process.platform,
  }));
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(messageOf(error));
    process.exitCode = 1;
  }
}
