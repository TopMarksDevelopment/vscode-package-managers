import assert from 'node:assert/strict';

import {
  farther,
  isSecureOrLocal,
  LOCAL_HOSTS,
  mayLeadTo,
  placeOfAddress,
  placeOfHost,
} from '../extension/localHosts';

describe('the addresses a credential may be sent over', () => {
  it('are https anywhere, and http only to this machine', () => {
    for (const address of [
      'https://registry.example.test/simple/',
      'https://10.0.0.1/',
      'http://localhost:8080/x',
      'http://127.0.0.1/',
      'http://[::1]:9000/',
    ]) {
      assert.equal(isSecureOrLocal(new URL(address)), true, address);
    }

    for (const address of [
      'http://registry.example.test/',
      'http://localhost.example.test/',
      'http://127.0.0.1.example.test/',
      'http://127.0.0.2/',
      'http://0.0.0.0/',
      'http://user@localhost.evil.test/',
      'ftp://localhost/',
      'file:///srv/wheels',
    ]) {
      assert.equal(isSecureOrLocal(new URL(address)), false, address);
    }
  });

  it('are named by host as a URL spells it, a user name in the address notwithstanding', () => {
    assert.deepEqual([...LOCAL_HOSTS].sort(), ['127.0.0.1', '[::1]', 'localhost']);
    assert.equal(isSecureOrLocal(new URL('http://evil.test@localhost/')), true);
    assert.equal(isSecureOrLocal(new URL('http://localhost@evil.test/')), false);
    assert.equal(isSecureOrLocal(new URL('HTTP://LOCALHOST/')), true);
  });
});

describe('where an address is, for a redirect', () => {
  it('is this machine for every spelling of it, as a URL writes the host', () => {
    for (const address of [
      'http://localhost/',
      'http://LOCALHOST./',
      'http://registry.localhost/',
      'http://127.0.0.1/',
      'http://127.0.0.2/',
      'http://127.255.255.254/',
      'http://2130706433/',
      'http://0x7f.1/',
      'http://0.0.0.0/',
      'http://0/',
      'http://[::1]/',
      'http://[0:0:0:0:0:0:0:1]/',
      'http://[::]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:7f00:2]/',
      'http://[::ffff:0.0.0.0]/',
      'http://[::127.0.0.1]/',
    ]) {
      assert.equal(placeOfHost(new URL(address).hostname), 'thisMachine', address);
    }
  });

  it('is a private network for the private, unique-local and link-local ranges', () => {
    for (const address of [
      'http://10.0.0.1/',
      'http://10.255.255.255/',
      'http://172.16.0.1/',
      'http://172.31.255.255/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[fc00::1]/',
      'http://[fd12:3456::1]/',
      'http://[fe80::1]/',
      'http://[::ffff:10.0.0.1]/',
      'http://[::ffff:169.254.169.254]/',
    ]) {
      assert.equal(placeOfHost(new URL(address).hostname), 'privateNetwork', address);
    }
  });

  it('is a private network for the shared, benchmarking and site-local ranges too', () => {
    for (const address of [
      'http://100.64.0.1/',
      'http://100.100.100.200/latest/meta-data/',
      'http://100.127.255.255/',
      'http://198.18.0.1/',
      'http://198.19.255.255/',
      'http://[fec0::1]/',
      'http://[fef0::1]/',
      'http://[::ffff:100.100.100.200]/',
      'http://[64:ff9b:1::a00:1]/',
    ]) {
      assert.equal(placeOfHost(new URL(address).hostname), 'privateNetwork', address);
    }
  });

  it('is where the IPv4 address inside a NAT64 or 6to4 address is, which is where it ends up', () => {
    for (const [address, place] of [
      ['http://[64:ff9b::7f00:1]/', 'thisMachine'],
      ['http://[64:ff9b::127.0.0.1]/', 'thisMachine'],
      ['http://[64:ff9b::a00:1]/', 'privateNetwork'],
      ['http://[64:ff9b::a9fe:a9fe]/', 'privateNetwork'],
      ['http://[64:ff9b::6464:64c8]/', 'privateNetwork'],
      ['http://[2002:7f00:1::]/', 'thisMachine'],
      ['http://[2002:c0a8:101::1]/', 'privateNetwork'],
      ['http://[64:ff9b::808:808]/', 'elsewhere'],
      ['http://[2002:808:808::1]/', 'elsewhere'],
    ] as const) {
      assert.equal(placeOfHost(new URL(address).hostname), place, address);
    }

    assert.equal(placeOfAddress('64:ff9b::10.1.2.3'), 'privateNetwork');
    assert.equal(placeOfAddress('2002:a00:1::%eth0'), 'privateNetwork');
  });

  it('is elsewhere for a public address, and not known for a name until it is resolved', () => {
    for (const address of [
      'http://100.63.255.255/',
      'http://100.128.0.1/',
      'http://198.17.255.255/',
      'http://198.20.0.1/',
      'http://[fe00::1]/',
      'http://[64:ff9b:2::a00:1]/',
      'http://[2003:a00:1::]/',
      'http://8.8.8.8/',
      'http://172.32.0.1/',
      'http://172.15.255.255/',
      'http://192.169.0.1/',
      'http://128.0.0.1/',
      'http://[2001:db8::1]/',
      'http://[::ffff:8.8.8.8]/',
    ]) {
      assert.equal(placeOfHost(new URL(address).hostname), 'elsewhere', address);
    }

    for (const name of ['registry.example.test', 'localhost.example.test', '127.0.0.1.nip.io']) {
      assert.equal(placeOfHost(name), undefined, name);
    }
  });

  it('reads a resolved address as written, without brackets', () => {
    assert.equal(placeOfAddress('127.0.0.3'), 'thisMachine');
    assert.equal(placeOfAddress('::1'), 'thisMachine');
    assert.equal(placeOfAddress('::ffff:127.0.0.1'), 'thisMachine');
    assert.equal(placeOfAddress('192.168.0.10'), 'privateNetwork');
    assert.equal(placeOfAddress('93.184.215.14'), 'elsewhere');
  });

  it('may lead only as near as the first address was, never nearer', () => {
    assert.equal(mayLeadTo('thisMachine', 'thisMachine'), true);
    assert.equal(mayLeadTo('thisMachine', 'privateNetwork'), true);
    assert.equal(mayLeadTo('thisMachine', 'elsewhere'), true);
    assert.equal(mayLeadTo('privateNetwork', 'privateNetwork'), true);
    assert.equal(mayLeadTo('privateNetwork', 'elsewhere'), true);
    assert.equal(mayLeadTo('privateNetwork', 'thisMachine'), false);
    assert.equal(mayLeadTo('elsewhere', 'elsewhere'), true);
    assert.equal(mayLeadTo('elsewhere', 'privateNetwork'), false);
    assert.equal(mayLeadTo('elsewhere', 'thisMachine'), false);
  });

  it('is bound by a chain to the farthest place it has reached, never back nearer', () => {
    assert.equal(farther(undefined, 'privateNetwork'), 'privateNetwork');
    assert.equal(farther('thisMachine', undefined), 'thisMachine');
    assert.equal(farther(undefined, undefined), undefined);
    assert.equal(farther('thisMachine', 'privateNetwork'), 'privateNetwork');
    assert.equal(farther('privateNetwork', 'elsewhere'), 'elsewhere');
    assert.equal(farther('elsewhere', 'thisMachine'), 'elsewhere');
    assert.equal(farther('privateNetwork', 'thisMachine'), 'privateNetwork');
  });
});
