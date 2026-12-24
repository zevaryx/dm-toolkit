import assert from 'node:assert/strict';
import type { NetworkInterfaceInfo } from 'node:os';
import { test } from 'node:test';
import { callerOf, isAllowedHost, lanAddresses } from '../../src/server/network.ts';

function v4(address: string, o: { internal?: boolean; mac?: string } = {}): NetworkInterfaceInfo[] {
  return [{
    family: 'IPv4', address, netmask: '255.255.255.0', cidr: `${address}/24`,
    mac: o.mac ?? '3c:22:fb:00:00:01', internal: o.internal ?? false,
  }];
}

test('picks addresses a phone can reach, home Wi-Fi first', () => {
  assert.deepEqual(lanAddresses({
    lo: v4('127.0.0.1', { internal: true }),
    docker0: v4('172.17.0.1'),
    'vEthernet (WSL)': v4('172.20.0.1'),
    'VMware Network Adapter VMnet8': v4('192.168.80.1'),
    'Ethernet 2': v4('192.168.56.1', { mac: '0a:00:27:00:00:05' }),
    utun3: v4('100.101.1.1'),
    'Bluetooth Network Connection': v4('169.254.8.8'),
    Ethernet: v4('10.0.0.5'),
    eth1: v4('192.168.1.21'),
    'Wi-Fi': v4('192.168.1.20'),
  }), ['192.168.1.20', '192.168.1.21', '10.0.0.5']);
  assert.deepEqual(lanAddresses({ en0: v4('169.254.1.1') }), []);
  assert.deepEqual(lanAddresses({}), []);
});

test('the DM\'s own computer is known by its socket addresses', () => {
  const own = (remoteAddress: string, localAddress: string): boolean | undefined =>
    callerOf({ remoteAddress, localAddress })?.own;
  assert.equal(own('127.0.0.1', '127.0.0.1'), true);
  assert.equal(own('192.168.1.20', '192.168.1.20'), true);
  assert.equal(own('::ffff:127.0.0.1', '::ffff:127.0.0.1'), true);
  assert.equal(own('192.168.1.31', '192.168.1.20'), false);
  assert.equal(callerOf({}), null);
});

test('allowed Host names', () => {
  for (const host of [
    'localhost', 'LOCALHOST:3000', '192.168.1.20:3000', '127.0.0.1', 'dm-laptop', 'DM-Laptop.local:80',
  ]) assert.ok(isAllowedHost(host, 'DM-Laptop'), host);
  assert.ok(isAllowedHost('mac', 'mac.local'));
  for (const host of [
    '', 'evil.test', 'localhost.evil.test', '192.168.1.20.evil.test', '999.1.1.1', '[::1]:3000',
    'localhost:', 'localhost:123456', 'user@localhost', 'localhost/x', 'dm-laptop.local.evil.test',
  ]) assert.ok(!isAllowedHost(host, 'DM-Laptop'), host);
});
