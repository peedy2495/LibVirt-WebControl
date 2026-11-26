import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { createLibvirt, bootMenuXml, vmActions } from '../libvirt.mjs';
import { createServer } from '../server.mjs';

const uuid = '11111111-2222-3333-4444-555555555555';
const fixture = `<domain type='kvm'><name>Test VM</name><uuid>${uuid}</uuid><metadata><demo:data xmlns:demo='urn:demo' value='a &amp; b'/></metadata><os firmware='efi'><type arch='x86_64'>hvm</type><loader readonly='yes' type='pflash'>/firmware/code.fd</loader><nvram>/nvram/vars.fd</nvram></os><devices><disk type='file'><source file='/disks/test.qcow2'/><boot order='1'/></disk><interface><boot order='2'/></interface></devices></domain>`;
function fake({ state = 'running', saved = false, persistent = true } = {}) {
  let xml = fixture;
  let liveXml = fixture;
  const calls = [];
  const run = async (_bin, args) => {
    const command = args[2];
    calls.push(args.slice(2));
    if (command === 'dumpxml') return { stdout: args.includes('--inactive') || state === 'shut off' ? xml : liveXml.replace('<domain ', "<domain id='6' ") };
    if (command === 'domstate') return { stdout: state };
    if (command === 'dominfo') return { stdout: `Persistent: ${persistent ? 'yes' : 'no'}\nManaged save: ${saved ? 'yes' : 'no'}` };
    if (command === 'define') { xml = await readFile(args[4], 'utf8'); return { stdout: 'defined' }; }
    if (vmActions.includes(command)) {
      state = { start: 'running', suspend: 'paused', resume: 'running', destroy: 'shut off' }[command] || state;
      if (command === 'start') liveXml = xml;
      return { stdout: 'success' };
    }
    throw new Error(`Unexpected command: ${command}`);
  };
  return { run, calls, xml: () => xml };
}
test('bootmenu update preserves UEFI, NVRAM, namespaces, disks and boot order', () => {
  const parser = new XMLParser({ ignoreAttributes: false });
  const expected = parser.parse(fixture);
  const changed = parser.parse(bootMenuXml(fixture, true));
  assert.equal(changed.domain.os.bootmenu['@_enable'], 'yes');
  assert.equal(changed.domain.os.bootmenu['@_timeout'], '10000');
  delete changed.domain.os.bootmenu;
  assert.deepEqual(changed, expected);
  const disabled = parser.parse(bootMenuXml(bootMenuXml(fixture, true), false));
  assert.equal(disabled.domain.os.bootmenu['@_enable'], 'no');
  assert.ok(!Array.isArray(disabled.domain.os.bootmenu));
});
test('actions use UUIDs and obey domain states', async () => {
  const f = fake({ state: 'shut off' });
  const client = createLibvirt('test:///default', f.run);
  await assert.rejects(client.action('Test VM', 'reboot'), /Zustand/);
  await client.action('Test VM', 'start');
  await client.action('Test VM', 'suspend');
  await assert.rejects(client.action('Test VM', 'shutdown'), /Zustand/);
  await client.action('Test VM', 'resume');
  await client.action('Test VM', 'shutdown');
  await client.action('Test VM', 'reboot');
  assert.deepEqual(f.calls.filter(args => vmActions.includes(args[0])), ['start', 'suspend', 'resume', 'shutdown', 'reboot'].map(action => [action, '--domain', uuid]));
});
test('hard actions require explicit confirmation and unknown actions never execute', async () => {
  const f = fake();
  const client = createLibvirt('test:///default', f.run);
  await assert.rejects(client.action('Test VM', 'destroy'), /bestätigt/);
  await assert.rejects(client.action('Test VM', 'reset', 'true'), /bestätigt/);
  await assert.rejects(client.action('Test VM', 'undefine', true), /Unbekannte/);
  assert.equal(f.calls.length, 0);
  await client.action('Test VM', 'reset', true);
  assert.equal((await client.action('Test VM', 'destroy', true)).state, 'shut off');
});
test('bootmenu save backs up original XML, validates definition and cleans temporary file', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'webcontrol-test-'));
  try {
    const f = fake();
    const client = createLibvirt('test:///default', f.run, { backupDir: directory });
    const result = await client.setBootMenu('Test VM', true);
    assert.equal(result.bootMenu.enabled, true);
    assert.equal(result.bootMenu.pending, true);
    const backups = await readdir(directory);
    assert.equal(backups.length, 1);
    assert.equal(await readFile(path.join(directory, backups[0]), 'utf8'), fixture);
    const definition = f.calls.find(args => args[0] === 'define');
    assert.equal(definition[3], '--validate');
    await assert.rejects(readFile(definition[2]), { code: 'ENOENT' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test('saved RAM state and transient domains block bootmenu changes', async () => {
  for (const options of [{ saved: true }, { persistent: false }]) {
    const f = fake(options);
    const client = createLibvirt('test:///default', f.run);
    await assert.rejects(client.setBootMenu('Test VM', true));
    assert.equal(f.calls.some(args => args[0] === 'define'), false);
  }
});
test('control API rejects unsafe requests before calling libvirt', async t => {
  const mutations = [];
  const server = createServer({ defaultVm: 'Test VM' }, {
    details: async name => ({ name }),
    action: async (...args) => { mutations.push(args); return { state: 'running' }; },
    setBootMenu: async (...args) => { mutations.push(args); return { bootMenu: { enabled: true } }; },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const route of ['/api', '/api/']) {
    const docs = await fetch(base + route);
    assert.equal(docs.status, 200);
    assert.match(docs.headers.get('content-type'), /text\/html/);
    assert.match(await docs.text(), /API ausprobieren/);
  }
  for (const route of ['/api.js', '/api.css']) assert.equal((await fetch(base + route)).status, 200);
  assert.equal(mutations.length, 0);
  const post = (route, body, headers = {}) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: JSON.stringify(body) });
  assert.equal((await post('/api/action', { vm: 'Test VM', action: 'start' }, { Origin: 'https://foreign.example' })).status, 403);
  assert.equal((await post('/api/action', { vm: 'Test VM' }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post('/api/action', { vm: 'Test VM', extra: 'x'.repeat(5000) })).status, 413);
  assert.equal((await post('/api/action', null)).status, 400);
  assert.equal((await fetch(base + '/api/action?vm=Test%20VM&action=start')).status, 404);
  assert.equal(mutations.length, 0);
  assert.equal((await post('/api/action', { vm: 'Test VM', action: 'start' })).status, 200);
  assert.equal((await post('/api/boot-menu', { vm: 'Test VM', enabled: true })).status, 200);
  assert.deepEqual(mutations, [['Test VM', 'start', undefined], ['Test VM', true]]);
});
