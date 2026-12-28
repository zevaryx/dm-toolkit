/** Addresses: ours to print, who is calling, and through which door. */
import type { IncomingMessage } from 'node:http';
import { BlockList, isIP, isIPv4, isIPv6 } from 'node:net';
import type { Socket } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import type { NetworkInterfaceInfo } from 'node:os';

type Interfaces = NodeJS.Dict<NetworkInterfaceInfo[]>;

/** Adapters of virtual machines, containers and VPNs. A phone on the Wi-Fi cannot reach them. */
const VIRTUAL_NAME =
  /^(docker|br-|bridge|veth|virbr|vmnet|vboxnet|vnet|lxc|lxd|podman|cni|flannel|utun|tun|tap|ppp|wg|zt|ham|awdl|llw)|virtual|vmware|vethernet|hyper-v|wsl|loopback|bluetooth|tailscale|zerotier|hamachi|wireguard|openvpn|vpn/i;
/** VirtualBox and VMware host adapters, which Windows may simply call "Ethernet 2". */
const VIRTUAL_MAC = /^(0a:00:27|00:50:56:c0)/i;
const WIFI_NAME = /wi-?fi|wlan|wireless|^wl|^en0$/i;

function isLan(info: NetworkInterfaceInfo): boolean {
  return info.family === 'IPv4' && !info.internal && !info.address.startsWith('169.254.') &&
    !VIRTUAL_MAC.test(info.mac);
}

/** Lower is more likely to be the home network. */
function rank(name: string, address: string): number {
  const range = address.startsWith('192.168.') ? 0
    : address.startsWith('10.') ? 2
    : /^172\.(1[6-9]|2\d|3[01])\./.test(address) ? 4
    : 6;
  return range + (WIFI_NAME.test(name) ? 0 : 1);
}

/** This computer's addresses on the home network, the most likely one first. */
export function lanAddresses(interfaces: Interfaces = networkInterfaces()): string[] {
  return Object.entries(interfaces)
    .filter(([name]) => !VIRTUAL_NAME.test(name))
    .flatMap(([name, infos]) =>
      (infos ?? []).filter(isLan).map(({ address }) => ({ address, rank: rank(name, address) })))
    .sort((a, b) => a.rank - b.rank)
    .map(({ address }) => address);
}

function plainAddress(address: string): string {
  return address.replace(/^::ffff:/i, '');
}

/** The connections of the public door, with the only Host that each may name. */
const publicHosts = new WeakMap<object, string>();

/**
 * Marks a connection as one from the internet. Without a mark it counts as one from home, so this
 * has to come before anything else that looks at the socket.
 */
export function markPublic(socket: Socket, host: string): void {
  publicHosts.set(socket, host);
}

/** Null: a home door. */
export function publicHostOf(socket: object): string | null {
  return publicHosts.get(socket) ?? null;
}

const HOME = new BlockList();
for (const [net, prefix] of [
  ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10], ['169.254.0.0', 16], ['127.0.0.0', 8],
] as const) HOME.addSubnet(net, prefix);

/** False for anything but an IPv4 address of a home network or of this computer. */
export function isHomeAddress(address: string): boolean {
  return isIPv4(address) && HOME.check(address);
}

/** An address of one of this computer's adapters, which on some networks is a public one. */
function isOwnAddress(address: string): boolean {
  return Object.values(networkInterfaces()).some((infos) => infos?.some((info) => info.address === address));
}

export interface Caller { address: string; own: boolean }

/** Stands for every caller of the public door that is not known better. */
const INTERNET = 'internet';

/**
 * Who opened this connection, from the socket only. Null if it is already closed. Behind the public
 * door that is the proxy on this computer, which must never pass for the DM.
 */
export function callerOf(socket: { remoteAddress?: string; localAddress?: string }): Caller | null {
  if (!socket.remoteAddress) return null;
  if (publicHostOf(socket) !== null) return { address: INTERNET, own: false };
  const address = plainAddress(socket.remoteAddress);
  const own = (isIPv4(address) && address.startsWith('127.')) ||
    (socket.localAddress !== undefined && address === plainAddress(socket.localAddress));
  return { address, own };
}

/**
 * As callerOf, but on a public socket the address is the last value of X-Forwarded-For, which the
 * proxy adds. Those before it are whatever the caller sent.
 */
export function callerFrom(req: IncomingMessage): Caller | null {
  const caller = callerOf(req.socket);
  if (!caller || publicHostOf(req.socket) === null) return caller;
  const last = plainAddress([req.headers['x-forwarded-for'] ?? ''].flat().join(',').split(',').at(-1)?.trim() ?? '');
  return { address: isIP(last) === 0 ? INTERNET : last, own: false };
}

/** What limits count by. One household has at least a /64 of IPv6, so a single address means nothing. */
export function limitKey(address: string): string {
  if (!isIPv6(address)) return address;
  const [left = '', right] = new URL(`http://[${address.replace(/%.*$/, '')}]`).hostname.slice(1, -1).split('::');
  const start = left === '' ? [] : left.split(':');
  const end = right === undefined || right === '' ? [] : right.split(':');
  const zeros = Array<string>(8 - start.length - end.length).fill('0');
  return `${[...start, ...zeros, ...end].slice(0, 4).join(':')}::/64`;
}

const HOUR_MS = 3_600_000;

/** Destroys a connection from the internet at a home door, before anything is read. False if it did. */
export function createHomeCheck(log: (line: string) => void): (socket: Socket) => boolean {
  let saidAt = -Infinity;
  return (socket) => {
    const caller = callerOf(socket);
    const { localPort } = socket; // gone once it is destroyed
    if (caller && (caller.own || isHomeAddress(caller.address))) return true;
    socket.destroy();
    const now = performance.now();
    if (caller && now - saidAt >= HOUR_MS) {
      saidAt = now;
      log(`Refused a connection from the internet (${caller.address}). ` +
        `Your router may forward port ${localPort} to this computer. Turn that off.`);
    }
    return false;
  };
}

export interface ConnectionLimit {
  /** Keeps count of a new connection, or destroys it if there are too many. */
  admit(socket: Socket): void;
  destroyAll(): void;
}

/**
 * Limits open connections, so that guests cannot use them all up. The DM's own computer always
 * gets in, which server.maxConnections could not promise.
 */
export function createConnectionLimit(max: number, maxPerAddress: number): ConnectionLimit {
  const open = new Map<Socket, string>();
  return {
    admit(socket) {
      const caller = callerOf(socket);
      if (!caller) return void socket.destroy();
      const { address, own } = caller;
      const fromSame = [...open.values()].filter((a) => a === address).length;
      if (!own && (open.size >= max || fromSame >= maxPerAddress)) return void socket.destroy();
      open.set(socket, address);
      socket.on('close', () => open.delete(socket));
    },
    destroyAll() {
      for (const socket of open.keys()) socket.destroy();
    },
  };
}

/** Names a request's Host may use at home: localhost, a home address, or this computer's own name or address. */
export function isAllowedHost(host: string, ownName: string = hostname()): boolean {
  const [, found, port = '0'] = /^([A-Za-z0-9._-]+)(?::(\d{1,5}))?$/.exec(host) ?? [];
  if (found === undefined || Number(port) > 65_535) return false;
  const name = found.toLowerCase();
  const own = ownName.toLowerCase().replace(/\.local$/, '');
  if (isIPv4(name)) return isHomeAddress(name) || isOwnAddress(name);
  return name === 'localhost' || name === own || name === `${own}.local`;
}

/** Browsers never send these. At a home door they mean a proxy that points at the wrong port. */
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'forwarded'];

/** Whether the request names this app the way its door allows. */
export function isRightHost(req: IncomingMessage): boolean {
  const { host } = req.headers;
  if (host === undefined) return false;
  const publicHost = publicHostOf(req.socket);
  if (publicHost !== null) return host.toLowerCase() === publicHost;
  return isAllowedHost(host) && PROXY_HEADERS.every((name) => req.headers[name] === undefined);
}
