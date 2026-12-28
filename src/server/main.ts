/** Command line: flags, terminal text and exit codes. */
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createApp } from './app.ts';
import type { AppOptions } from './app.ts';
import { COMMAND, PLAIN_COMMAND } from './command.ts';
import { lockOffline, restoreOffline } from './db.ts';
import { isHomeAddress } from './network.ts';
import { findRunning, openBrowser } from './running.ts';
import { forgetSeenOffline, messageOf, removePasswordOffline } from './store.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DEFAULT_PORT = 3000;
const TLS_PORT_OFFSET = 443;
const PUBLIC_PORT_OFFSET = 80;
/** The page around YouTube's player is on the port after each of the others. */
const MAX_PORT = 65535 - 1;
/** Far enough to miss all ports of another copy of the app. */
const NEXT_TRY = 10;

const HELP = `D&D DM Toolkit

Usage: ${COMMAND} [options]

  -p, --port <number>  Port to use (default ${DEFAULT_PORT})
      --cert <file>    Certificate for HTTPS. Needs --key.
      --key <file>     Private key for HTTPS. Needs --cert.
      --restore <name> Go back to a backup, then stop. Use latest, or a file name
                       from data/backups. The current data is kept as a backup.
      --data <folder>  Where maps, sounds and settings are kept.
      --public-url <address>
                       What people open from the internet, such as
                       https://dnd.example.com. A proxy on this computer must
                       send it to port ${DEFAULT_PORT + PUBLIC_PORT_OFFSET}.
      --open           Open the DM page in the browser
      --reset-password Remove the DM password, sign out all DM devices, then stop.
                       Maps and sounds are kept.
  -h, --help           Show this help
  -v, --version        Show the version

HTTPS uses the port plus ${TLS_PORT_OFFSET}, which is ${DEFAULT_PORT + TLS_PORT_OFFSET} by default.
YouTube videos need the port after each of these: ${DEFAULT_PORT + 1}, and ${DEFAULT_PORT + TLS_PORT_OFFSET + 1} with HTTPS.
A public address uses the port plus ${PUBLIC_PORT_OFFSET} and the port after that, on this computer only.`;

export interface BannerInfo {
  port: number; tlsPort: number | null; joinCode: string;
  /** Best first. */
  addresses: readonly string[];
  platform: NodeJS.Platform;
  hasPassword?: boolean;
  publicUrl?: string | null;
  /** The link for the first password of the public address. */
  setupUrl?: string | null;
  isDocker?: boolean;
}

/** Stands for the address that a container cannot know. */
const SERVER_ADDRESS = 'SERVER-ADDRESS';

export function banner({
  port, tlsPort, joinCode, addresses, platform, hasPassword = false, publicUrl = null, setupUrl = null, isDocker = false,
}: BannerInfo): string {
  const phoneUrl = (address: string): string =>
    tlsPort === null ? `http://${address}:${port}` : `https://${address}:${tlsPort}`;
  const [address = isDocker ? SERVER_ADDRESS : undefined, ...others] = addresses;
  const lines = ['D&D DM Toolkit is running.', ''];
  if (!isDocker) lines.push(`DM screen (laptop, this computer):  http://localhost:${port}`);
  const isPublic = publicUrl !== null && hasPassword;
  // Plain HTTP is not for the password then, so no other device can sign in there.
  const showsPhones = !isPublic || tlsPort !== null;
  if (address === undefined) {
    lines.push(
      '',
      'No Wi-Fi or network found. Only this computer can connect. Connect to Wi-Fi, then start the app again.',
    );
  } else {
    if (showsPhones) lines.push(`DM screen (phone, same Wi-Fi):      ${phoneUrl(address)}`);
    lines.push(`Table display (projector):          http://${address}:${port}/table`);
    if (address === SERVER_ADDRESS) {
      lines.push(`${SERVER_ADDRESS} is the home address of the computer running Docker. ` +
        'To show it here, set DMTK_HOME_ADDRESS.');
    }
    if (showsPhones && others.length > 0) lines.push(`If phones cannot connect, try: ${others.map(phoneUrl).join('  ')}`);
  }
  if (isPublic) lines.push(`DM screen (away from home):         ${publicUrl}`);
  if (setupUrl !== null) {
    lines.push('', 'The public address is off until you set a password. Open this link once:', setupUrl);
  }
  if (platform === 'win32') lines.push('If Windows asks, allow access on private networks.');
  lines.push(
    '',
    hasPassword ? 'DM devices sign in with your password.' : `Join code: ${joinCode.slice(0, 3)} ${joinCode.slice(3)}`,
    '',
    isDocker ? 'To stop: docker compose down' : 'Keep this window open. Press Ctrl+C to stop.',
    '',
  );
  return lines.join('\n');
}

/** What is not here was not asked for. */
interface Settings {
  /** As it was given. */
  dataDir?: string;
  /** Such as https://dnd.example.com, without a slash at the end. */
  publicUrl?: string;
  homeAddress?: string;
  isDocker?: true;
  open?: true;
}
type Flags =
  | { show: 'help' }
  | { show: 'version' }
  | { show: 'restore'; which: string; dataDir?: string }
  | { show: 'reset-password'; dataDir?: string }
  | ({ show: null; port: number; tls: { cert: string; key: string } | null } & Settings);

/** Throws an Error with a message for the user. */
function readPublicUrl(value: string): string {
  if (!/^https:\/\//i.test(value)) {
    throw new Error(`The public address must start with https://, for example https://dnd.example.com. You gave: ${value}`);
  }
  const wrong = `The public address must be only a name, for example https://dnd.example.com. You gave: ${value}`;
  // Before URL reads it, because that drops an empty query and turns \ into /.
  if (!/^https:\/\/[^/?#@\\\s]+\/?$/i.test(value) || !URL.canParse(value)) throw new Error(wrong);
  const { hostname, port, origin } = new URL(value);
  // YouTube needs the port after it.
  if (isIPv4(hostname) || hostname.startsWith('[') || port === '0' || Number(port) > MAX_PORT) throw new Error(wrong);
  return origin;
}

/** Throws an Error with a message for the user. An empty variable counts as not set. */
export function readFlags(args: string[], env: NodeJS.ProcessEnv = {}): Flags {
  const { values } = parseArgs({
    args,
    options: {
      port: { type: 'string', short: 'p' },
      cert: { type: 'string' },
      key: { type: 'string' },
      restore: { type: 'string' },
      data: { type: 'string' },
      'public-url': { type: 'string' },
      open: { type: 'boolean' },
      'reset-password': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.help) return { show: 'help' };
  if (values.version) return { show: 'version' };
  if (values.data === '') throw new Error('Use --data with the name of a folder.');
  const dataDir = values.data ?? (env.DMTK_DATA || undefined);
  const data = dataDir === undefined ? {} : { dataDir };
  if (values.restore !== undefined) return { show: 'restore', which: values.restore, ...data };
  if (values['reset-password']) return { show: 'reset-password', ...data };
  const { cert, key } = values;
  if ((cert === undefined) !== (key === undefined)) throw new Error('Use --cert and --key together.');
  const tls = cert !== undefined && key !== undefined ? { cert, key } : null;
  const publicUrl = values['public-url'] ?? (env.DMTK_PUBLIC_URL || undefined);
  const max = MAX_PORT - (tls ? TLS_PORT_OFFSET : publicUrl !== undefined ? PUBLIC_PORT_OFFSET : 0);
  const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
  if (!/^\d+$/.test(values.port ?? '0') || port < 1 || port > max) {
    throw new Error(`The port must be a number from 1 to ${max}.`);
  }
  const settings: Settings = { ...data };
  if (publicUrl !== undefined) settings.publicUrl = readPublicUrl(publicUrl);
  const homeAddress = env.DMTK_HOME_ADDRESS || undefined;
  if (homeAddress !== undefined) {
    if (!isHomeAddress(homeAddress)) {
      throw new Error(`DMTK_HOME_ADDRESS must be a number such as 192.168.1.20. You gave: ${homeAddress}`);
    }
    settings.homeAddress = homeAddress;
  }
  if (env.DMTK_DOCKER === '1') settings.isDocker = true;
  if (values.open) settings.open = true;
  return { show: null, port, tls, ...settings };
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

function startError(error: unknown, basePort: number, offsets: readonly number[]): string {
  if (error instanceof Error && 'code' in error) {
    const port = 'port' in error && typeof error.port === 'number' ? error.port : basePort;
    const next = basePort + NEXT_TRY <= MAX_PORT - TLS_PORT_OFFSET ? basePort + NEXT_TRY : DEFAULT_PORT;
    if (error.code === 'EADDRINUSE') {
      const needed = offsets.flatMap((offset) => [basePort + offset, basePort + offset + 1]);
      return `The app needs ports ${needed.slice(0, -1).join(', ')} and ${needed.at(-1)}. Port ${port} is already in use. ` +
        'The app may already be open in another window. ' +
        `Close it, or start with --port ${next}.`;
    }
    if (error.code === 'EACCES' && 'port' in error) {
      return `This computer does not allow the app to use port ${port}. Start with --port ${DEFAULT_PORT}.`;
    }
  }
  return messageOf(error);
}

/** Returns what to print. Throws if a running app has the data. */
async function resetPassword(dataDir: string): Promise<string> {
  const lock = lockOffline(dataDir);
  if (!lock) throw new Error('The app is running. Stop it, then run this again.');
  try {
    return (await removePasswordOffline(dataDir))
      ? 'The DM password was removed. All DM devices are signed out. Your maps and sounds are kept. Start the app again.'
      : 'No DM password is set. Nothing changed.';
  } finally {
    lock.release();
  }
}

/** For a shortcut that was pressed twice. False if no app that answers runs on this data. */
async function openTheRunningOne(dataDir: string): Promise<boolean> {
  const lock = lockOffline(dataDir);
  if (lock) {
    lock.release();
    return false;
  }
  const url = await findRunning(dataDir);
  if (url === null) return false;
  console.log('D&D DM Toolkit is already running in another window.');
  await showInBrowser(url);
  return true;
}

async function showInBrowser(url: string): Promise<void> {
  if (await openBrowser(url)) return;
  console.log(`Could not open the browser. Open ${new URL(url).origin} yourself.`); // never the key
}

async function main(): Promise<void> {
  const flags = readFlags(process.argv.slice(2), process.env);
  if (flags.show === 'help') return console.log(HELP);
  if (flags.show === 'version') return console.log(await readVersion());

  const dataDir = flags.dataDir === undefined ? join(ROOT, 'data') : resolve(flags.dataDir);
  if (flags.show === 'restore') {
    const log = (line: string): void => console.log(line);
    await restoreOffline(dataDir, flags.which, { log });
    // The backup is in place whatever comes of this.
    await forgetSeenOffline(dataDir, log).catch((error: unknown) => log(messageOf(error)));
    return console.log(`Backup restored. Start the app with: ${PLAIN_COMMAND}`);
  }
  if (flags.show === 'reset-password') return console.log(await resetPassword(dataDir));
  if (flags.open && (await openTheRunningOne(dataDir))) return;

  const options: AppOptions = {
    port: flags.port, dataDir, log: (line) => console.log(line), version: await readVersion(),
    // Only the launchers of a package name a command.
    install: flags.isDocker ? 'docker' : process.env.DMTK_COMMAND ? 'installed' : 'source',
    learnsAddress: flags.isDocker,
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
  if (flags.homeAddress !== undefined) options.homeAddress = flags.homeAddress;
  if (flags.publicUrl !== undefined) {
    options.publicDoor = { url: flags.publicUrl, port: flags.port + PUBLIC_PORT_OFFSET };
  }
  const offsets = [0, ...(options.publicDoor ? [PUBLIC_PORT_OFFSET] : []), ...(flags.tls ? [TLS_PORT_OFFSET] : [])];
  const app = await createApp(options).catch((error: unknown) => {
    throw new Error(startError(error, flags.port, offsets), { cause: error });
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
    addresses: app.addresses, platform: process.platform,
    hasPassword: app.hasPassword(), publicUrl: flags.publicUrl, setupUrl: app.setupUrl(), isDocker: flags.isDocker,
  }));
  if (flags.open) {
    console.log('Opening the DM page in your browser…');
    await showInBrowser(app.ownUrl());
  }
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
