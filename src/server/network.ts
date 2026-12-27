/** Addresses: ours to print, and who is calling. */
import { isIPv4 } from 'node:net';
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

export interface Caller { address: string; own: boolean }

/** Who opened this connection, from the socket only. Null if it is already closed. */
export function callerOf(socket: { remoteAddress?: string; localAddress?: string }): Caller | null {
  if (!socket.remoteAddress) return null;
  const address = plainAddress(socket.remoteAddress);
  const own = (isIPv4(address) && address.startsWith('127.')) ||
    (socket.localAddress !== undefined && address === plainAddress(socket.localAddress));
  return { address, own };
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

/** Names a request's Host may use: localhost, any IPv4 address, or this computer's own name. */
export function isAllowedHost(host: string, ownName: string = hostname()): boolean {
  const [, found, port = '0'] = /^([A-Za-z0-9._-]+)(?::(\d{1,5}))?$/.exec(host) ?? [];
  if (found === undefined || Number(port) > 65_535) return false;
  const name = found.toLowerCase();
  const own = ownName.toLowerCase().replace(/\.local$/, '');
  return name === 'localhost' || isIPv4(name) || name === own || name === `${own}.local`;
}
