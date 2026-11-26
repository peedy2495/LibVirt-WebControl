import test from 'node:test';
import assert from 'node:assert/strict';
import { createLibvirt } from '../libvirt.mjs';

const xml = (graphics, active = true) => `<domain ${active ? "id='6'" : ''}><name>Test VM</name><devices>${graphics}</devices></domain>`;
const client = body => createLibvirt('qemu:///system', async () => ({ stdout: body }));
test('finds the current local SPICE port among multiple graphics devices', async () => {
  assert.deepEqual(await client(xml("<graphics type='vnc' port='5901'/><graphics type='spice' port='5904'><listen type='address' address='127.0.0.1'/></graphics>")).target('Test VM'), { host: '127.0.0.1', port: 5904 });
});
test('supports legacy listen attribute and IPv6 loopback', async () => {
  assert.deepEqual(await client(xml("<graphics type='spice' port='5909' listen='::1'/>")).target('VM mit Leerzeichen'), { host: '::1', port: 5909 });
});
test('refuses stopped VMs, remote targets, missing graphics and invalid ports', async () => {
  for (const body of [xml('', false), xml(''), xml("<graphics type='spice' port='-1' listen='127.0.0.1'/>"), xml("<graphics type='spice' port='5900' listen='192.168.1.1'/>"), xml("<graphics type='spice' port='5900'><listen type='socket' socket='/tmp/spice'/></graphics>")]) {
    await assert.rejects(client(body).target('Test VM'));
  }
});
test('passes names literally to virsh without a shell', async () => {
  const calls = [];
  const libvirt = createLibvirt('qemu:///system', async (bin, args) => {
    calls.push({ bin, args });
    return { stdout: xml("<graphics type='spice' port='5904' listen='127.0.0.1'/>") };
  });
  const name = 'VM $(touch /tmp/should-not-exist)';
  await libvirt.target(name);
  assert.deepEqual(calls[0], { bin: 'virsh', args: ['--connect', 'qemu:///system', 'dumpxml', '--domain', name] });
  await assert.rejects(libvirt.target('--help'));
  assert.equal(calls.length, 1);
});
test('lists stopped and running domains with state', async () => {
  const libvirt = createLibvirt('qemu:///system', async (bin, args) => ({
    stdout: args.includes('list') ? 'Test VM\nOther VM\n' : args.at(-1) === 'Other VM' ? 'shut off\n' : 'running\n',
  }));
  assert.deepEqual(await libvirt.list(), [{ name: 'Test VM', state: 'running' }, { name: 'Other VM', state: 'shut off' }]);
});
