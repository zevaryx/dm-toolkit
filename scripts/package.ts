/** Makes the packages that people install, or the app folder for Docker. Runs on Linux. */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, realpathSync } from 'node:fs';
import {
  chmod, copyFile, cp, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { buildWeb } from './build.ts';

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CACHE = join(ROOT, 'node_modules', '.cache', 'dm-toolkit');
const TARGETS = ['win-x64', 'darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'] as const;
type Target = (typeof TARGETS)[number];
const SETUP = 'dm-toolkit-setup.exe';
const SUMS = 'SHA256SUMS';
/** Offered for download beside the packages. */
const EXTRAS = ['install.sh', 'compose.yaml', 'env.example'] as const;
/** In a package, everything else is 0644. */
const EXECUTABLE: readonly string[] = ['launch.sh', 'node/bin/node', 'pi/setup-kiosk.sh'];
/** The same for every build, so that the same files make the same package. */
const FILE_TIME = new Date('2000-01-01T00:00:00Z');
/** The version becomes part of folder names and of the installer's script. */
const VERSION = /^(\d+\.\d+\.\d+)(?:-[0-9A-Za-z.]+)?$/;

const HELP = `Makes the packages for all systems.

Usage: node scripts/package.ts --out <dir> [options]

  --out <dir>      Where the results go
  --target <name>  ${TARGETS.join(', ')}. Can be repeated. Default: all
  --version <v>    For tests. Default: the version in package.json
  --app-only       Makes <dir>/app without Node and launchers, for Docker. Needs one Linux target
  -h, --help       Show this help

Needs npm, curl, tar, gzip and unzip, and makensis (package nsis) for Windows.`;

interface Options { out: string; targets: Target[]; named: boolean; version: string; appOnly: boolean }

const isTarget = (name: string): name is Target => (TARGETS as readonly string[]).includes(name);

async function readJson(path: string): Promise<Record<string, unknown>> {
  const value: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (typeof value !== 'object' || value === null) throw new Error(`${path} does not hold an object.`);
  return value as Record<string, unknown>;
}

/** Null for --help. Throws an Error with a message for the user. */
async function readOptions(args: string[]): Promise<Options | null> {
  const { values } = parseArgs({
    args,
    options: {
      out: { type: 'string' },
      target: { type: 'string', multiple: true },
      version: { type: 'string' },
      'app-only': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return null;
  if (!values.out) throw new Error('Say where the results go: --out <dir>');
  const named = [...new Set(values.target ?? [])];
  const targets = named.filter(isTarget);
  if (targets.length !== named.length) throw new Error(`A target must be one of: ${TARGETS.join(', ')}`);
  const appOnly = values['app-only'] ?? false;
  if (appOnly && !(targets.length === 1 && targets[0]?.startsWith('linux-'))) {
    throw new Error('--app-only needs one Linux target, for example --target linux-x64');
  }
  const version = values.version ?? String((await readJson(join(ROOT, 'package.json'))).version);
  if (!VERSION.test(version)) throw new Error(`A version looks like 1.2.0. You gave: ${version}`);
  return {
    out: resolve(values.out), targets: named.length > 0 ? targets : [...TARGETS], named: named.length > 0, version, appOnly,
  };
}

async function hasCommand(name: string): Promise<boolean> {
  // The name goes in as an argument, not as part of the script.
  return run('sh', ['-c', 'command -v "$1"', 'sh', name]).then(() => true, () => false);
}

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

/** Paths of all files under `folder`, with /, in an order that does not depend on the disk. */
async function listFiles(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const odd = entries.find((entry) => !entry.isFile() && !entry.isDirectory());
  if (odd) throw new Error(`Not a plain file: ${join(odd.parentPath, odd.name)}`);
  return entries.filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1)).sort();
}

/** The path of Node's download, which matches the hash in packaging/node.json. */
async function fetchNode(target: Target): Promise<{ path: string; folder: string }> {
  const { version, files } = await readJson(join(ROOT, 'packaging', 'node.json')) as {
    version: string; files: Record<Target, { name: string; sha256: string }>;
  };
  const { name, sha256: expected } = files[target];
  const path = join(CACHE, name);
  const folder = name.replace(/\.(zip|tar\.gz)$/, '');
  if (existsSync(path) && (await sha256(path)) === expected) return { path, folder };

  await mkdir(CACHE, { recursive: true });
  const work = await mkdtemp(join(CACHE, 'download-'));
  try {
    const fresh = join(work, name);
    // curl, because Node's own fetch does not use a proxy by default.
    await run('curl', [
      '-fsSL', '--proto', '=https', '--retry', '3', '-o', fresh, `https://nodejs.org/dist/v${version}/${name}`,
    ]);
    const actual = await sha256(fresh);
    if (actual !== expected) {
      throw new Error(`${name} does not match packaging/node.json.\n  expected ${expected}\n  got      ${actual}`);
    }
    await rename(fresh, path);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  return { path, folder };
}

/** Puts Node's program and licence into `<app>/node`, unchanged: macOS checks the signature. */
async function addNode(app: string, target: Target, work: string): Promise<void> {
  const { path, folder } = await fetchNode(target);
  const program = target === 'win-x64' ? 'node.exe' : 'bin/node';
  const wanted = [`${folder}/${program}`, `${folder}/LICENSE`];
  await mkdir(work);
  if (target === 'win-x64') await run('unzip', ['-q', path, ...wanted, '-d', work]);
  else await run('tar', ['-xzf', path, '-C', work, ...wanted]);
  await mkdir(dirname(join(app, 'node', program)), { recursive: true });
  await rename(join(work, folder, program), join(app, 'node', program));
  await rename(join(work, folder, 'LICENSE'), join(app, 'node', 'LICENSE'));
}

/** Installs what the app needs at run time on the target, which may be another system. */
async function addDependencies(app: string, target: Target): Promise<void> {
  const [system = '', cpu = ''] = target.split('-');
  const os = system === 'win' ? 'win32' : system;
  await Promise.all(['package.json', 'package-lock.json'].map((name) => copyFile(join(ROOT, name), join(app, name))));
  await run('npm', [
    'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', `--os=${os}`, `--cpu=${cpu}`,
    ...(os === 'linux' ? ['--libc=glibc'] : []),
  ], { cwd: app });

  const modules = join(app, 'node_modules');
  if (!existsSync(join(modules, '@img', `sharp-${os}-${cpu}`))) {
    throw new Error(`npm did not install @img/sharp-${os}-${cpu}, which ${target} needs.`);
  }
  // npm also brings sharp for Alpine and for WebAssembly, and what only the latter needs.
  const native = [`sharp-${os}-${cpu}`, `sharp-libvips-${os}-${cpu}`];
  const extra = (await readdir(join(modules, '@img')))
    .filter((name) => name.startsWith('sharp-') && !native.includes(name)).map((name) => join('@img', name));
  const unused = [...extra, '@emnapi', 'tslib', '.bin', '.package-lock.json'];
  await Promise.all(unused.map((name) => rm(join(modules, name), { recursive: true, force: true })));
  await rm(join(app, 'package-lock.json'));
}

/** What every package and the Docker image have in common. */
async function makeApp(app: string, target: Target, version: string): Promise<void> {
  await mkdir(app, { recursive: true });
  await addDependencies(app, target);
  for (const folder of ['src/server', 'src/shared', 'dist/web']) {
    await cp(join(ROOT, folder), join(app, folder), { recursive: true });
  }
  await cp(join(ROOT, 'assets'), join(app, 'assets'), {
    recursive: true, filter: (path) => !path.endsWith('.ts'), // the script that draws the starter maps
  });
  await copyFile(join(ROOT, 'LICENSE'), join(app, 'LICENSE'));
  const { name, private: isPrivate, license, type, engines, dependencies } = await readJson(join(ROOT, 'package.json'));
  const info = { name, version, private: isPrivate, license, type, engines, dependencies };
  await writeFile(join(app, 'package.json'), `${JSON.stringify(info, null, 2)}\n`);
}

async function addLaunchers(app: string, target: Target): Promise<void> {
  const packaging = join(ROOT, 'packaging');
  await mkdir(join(app, 'pi'));
  await copyFile(join(ROOT, 'pi', 'setup-kiosk.sh'), join(app, 'pi', 'setup-kiosk.sh'));
  await copyFile(join(packaging, 'check.mjs'), join(app, 'check.mjs'));
  if (target !== 'win-x64') return copyFile(join(packaging, 'launch.sh'), join(app, 'launch.sh'));
  const script = await readFile(join(packaging, 'launch.cmd'), 'latin1');
  // cmd reads the file in the computer's own code page, and needs CRLF to find labels reliably.
  if (/[^\t\r\n -~]/.test(script)) throw new Error('packaging/launch.cmd must be plain ASCII.');
  await writeFile(join(app, 'launch.cmd'), script.replace(/\r?\n/g, '\r\n'), 'latin1');
}

/** Gives all files and folders the modes and the time that every build has. */
async function tidy(app: string): Promise<void> {
  const files = await listFiles(app);
  const entries = await readdir(app, { recursive: true, withFileTypes: true });
  // Folders without a file in them, such as those npm leaves behind, deepest first.
  const folders = entries.filter((entry) => entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name)).sort().reverse();
  for (const folder of folders) {
    if ((await readdir(folder)).length === 0) await rm(folder, { recursive: true });
  }
  for (const file of files) {
    await chmod(join(app, file), EXECUTABLE.includes(file) ? 0o755 : 0o644);
    await utimes(join(app, file), FILE_TIME, FILE_TIME);
  }
  for (const folder of [app, ...folders].filter((path) => existsSync(path))) await chmod(folder, 0o755);
}

/** `parent` holds the folder dm-toolkit. */
async function makeTar(parent: string, out: string): Promise<void> {
  await run('tar', [
    '--create', '--file', `${out}.tar`, '--directory', parent, '--sort=name', '--format=gnu',
    '--owner=0', '--group=0', '--numeric-owner', `--mtime=@${FILE_TIME.getTime() / 1000}`, 'dm-toolkit',
  ]);
  await run('gzip', ['-n', '-9', `${out}.tar`]);
}

/** NSIS commands that install and remove exactly the files in `app`. */
async function nsisFiles(app: string): Promise<{ install: string; remove: string }> {
  const files = await listFiles(app);
  const strange = files.find((file) => !/^[\w@.+/-]+$/.test(file));
  if (strange) throw new Error(`The installer cannot hold a file with this name: ${strange}`);
  const windows = (path: string): string => path.replaceAll('/', '\\');
  const folders = new Set<string>();
  const install: string[] = [];
  let current: string | null = null;
  for (const file of files) {
    const folder = dirname(file);
    if (folder !== current) {
      install.push(`SetOutPath "$INSTDIR\\app.new${folder === '.' ? '' : `\\${windows(folder)}`}"`);
      current = folder;
    }
    install.push(`File "${join(app, file)}"`);
    for (let up = folder; up !== '.'; up = dirname(up)) folders.add(up);
  }
  const remove = [
    ...files.map((file) => `Delete "$INSTDIR\\app\\${windows(file)}"`),
    ...[...folders].sort().reverse().map((folder) => `RMDir "$INSTDIR\\app\\${windows(folder)}"`),
    'RMDir "$INSTDIR\\app"',
  ];
  return { install: `${install.join('\n')}\n`, remove: `${remove.join('\n')}\n` };
}

async function makeSetup(app: string, work: string, out: string, version: string): Promise<void> {
  const { install, remove } = await nsisFiles(app);
  const installList = join(work, 'install.nsh');
  const removeList = join(work, 'remove.nsh');
  await writeFile(installList, install);
  await writeFile(removeList, remove);
  const sizes = await Promise.all((await listFiles(app)).map(async (file) => (await stat(join(app, file))).size));
  const sizeKb = Math.ceil(sizes.reduce((sum, size) => sum + size, 0) / 1024);
  await run('makensis', [
    '-V2', '-WX', '-INPUTCHARSET', 'UTF8', `-DVERSION=${version}`, `-DVERSION_NUMBERS=${VERSION.exec(version)?.[1]}.0`,
    `-DSIZE_KB=${sizeKb}`, `-DINSTALL_LIST=${installList}`, `-DREMOVE_LIST=${removeList}`, `-DOUT=${out}`,
    join(ROOT, 'packaging', 'windows.nsi'),
  ]);
}

async function makePackage(target: Target, version: string, work: string): Promise<string> {
  const parent = join(work, target);
  const app = join(parent, 'dm-toolkit');
  await makeApp(app, target, version);
  await addNode(app, target, join(parent, 'node-download'));
  await addLaunchers(app, target);
  await tidy(app);
  const name = target === 'win-x64' ? SETUP : `dm-toolkit-${target}.tar.gz`;
  if (target === 'win-x64') await makeSetup(app, parent, join(work, name), version);
  else await makeTar(parent, join(work, name.replace(/\.tar\.gz$/, '')));
  return name;
}

async function copyExtras(version: string, work: string): Promise<string[]> {
  await Promise.all(EXTRAS.map((name) => copyFile(join(ROOT, name), join(work, name))));
  // So that the installer can say what it installs before it has downloaded anything.
  const path = join(work, 'install.sh');
  const script = await readFile(path, 'utf8');
  const stamped = script.replace(/^release=''$/m, `release='${version}'`);
  if (stamped === script) throw new Error("install.sh has no line release=''.");
  await writeFile(path, stamped);
  return [...EXTRAS];
}

async function makeAppOnly({ out, targets: [target], version }: Options, work: string): Promise<void> {
  if (!target) throw new Error('No target.');
  const app = join(work, 'app');
  await makeApp(app, target, version);
  await tidy(app);
  const goal = join(out, 'app');
  if (existsSync(goal)) {
    const old = await readJson(join(goal, 'package.json')).catch(() => null);
    if (old?.name !== 'dm-toolkit') throw new Error(`${goal} is something else. Choose another folder.`);
    await rm(goal, { recursive: true });
  }
  await rename(app, goal);
  console.log(goal);
}

async function makeAll({ out, targets, named, version }: Options, work: string): Promise<void> {
  let wanted = targets;
  if (targets.includes('win-x64') && !(await hasCommand('makensis'))) {
    if (named) throw new Error('makensis is not installed, and win-x64 needs it. Run: sudo apt install nsis');
    console.log(`Skipped ${SETUP}: makensis is not installed. Run: sudo apt install nsis`);
    wanted = targets.filter((target) => target !== 'win-x64');
  }
  // All of them must have ended before `work` is removed, also when one fails.
  const results = await Promise.allSettled(wanted.map((target) => makePackage(target, version, work)));
  const names = [
    ...results.map((result) => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    }),
    ...(await copyExtras(version, work)),
  ].sort();
  const sums = await Promise.all(names.map(async (name) => `${await sha256(join(work, name))}  ${name}\n`));
  await writeFile(join(work, SUMS), sums.join(''));

  // Results of an earlier run must not look like results of this one.
  const all = [...TARGETS.map((target) => `dm-toolkit-${target}.tar.gz`), SETUP, SUMS, ...EXTRAS];
  await Promise.all(all.map((name) => rm(join(out, name), { force: true })));
  for (const name of [...names, SUMS]) {
    await rename(join(work, name), join(out, name));
    console.log(`${((await stat(join(out, name))).size / 1e6).toFixed(1).padStart(7)} MB  ${name}`);
  }
}

async function main(): Promise<void> {
  const options = await readOptions(process.argv.slice(2));
  if (!options) return console.log(HELP);
  const tools = options.appOnly ? ['npm'] : ['npm', 'curl', 'tar', 'gzip', 'unzip'];
  for (const tool of tools) if (!(await hasCommand(tool))) throw new Error(`${tool} is not installed.`);
  const missing = options.appOnly ? [] : EXTRAS.filter((name) => !existsSync(join(ROOT, name)));
  if (missing.length > 0) throw new Error(`Missing files: ${missing.join(', ')}`);
  await buildWeb(ROOT);
  await mkdir(options.out, { recursive: true });
  // Beside the results, so that they can be moved into place in one step.
  const work = await mkdtemp(join(options.out, '.work-'));
  try {
    await (options.appOnly ? makeAppOnly : makeAll)(options, work);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    // What npm or makensis had to say.
    if (error instanceof Error && 'stdout' in error && 'stderr' in error) console.error(`${error.stdout}${error.stderr}`);
    process.exitCode = 1;
  }
}
