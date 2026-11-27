import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { createServer } from '../server.mjs';
import https from 'node:https';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

test('focus, text and keys reach an authenticated TLS guest only with a compatible protocol', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'webcontrol-api-input-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const key = path.join(directory, 'key.pem'), cert = path.join(directory, 'cert.pem');
  execFileSync('openssl', ['req', '-new', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=test', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  let protocolVersion = 3;
  const calls = [];
  const token = 'a'.repeat(64);
  const guest = https.createServer({ key: await readFile(key), cert: await readFile(cert) }, async (req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    let text = ''; for await (const chunk of req) text += chunk;
    const query = JSON.parse(text);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/health') return res.end(JSON.stringify({ protocolVersion, operations: ['focus', 'text', 'keys'] }));
    calls.push({ operation: req.url, query });
    res.end(JSON.stringify({ operation: req.url.slice(1), focused: true, written: true, sent: true }));
  });
  await new Promise(resolve => guest.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => guest.close(resolve)));
  await writeFile(path.join(directory, 'token'), token);
  const settings = path.join(directory, 'agents.json');
  await writeFile(settings, JSON.stringify({ VM: { url: `https://127.0.0.1:${guest.address().port}`, tokenFile: path.join(directory, 'token'), caFile: cert } }));
  const server = createServer({ defaultVm: 'VM', guestAgentsFile: settings }, { identity: async () => ({ name: 'VM', uuid: 'VM' }) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const target = { vm: 'VM', path: '/0/2', nodeId: 'b'.repeat(24) };
  async function send(operation, extra = {}) {
    return fetch(base + '/api/agent/' + operation, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...target, ...extra }) });
  }
  assert.equal((await send('focus')).status, 200);
  assert.equal((await send('text', { text: 'test input' })).status, 200);
  assert.equal((await send('keys', { keys: ['Shift+Tab', 'Return'] })).status, 200);
  assert.deepEqual(calls.map(c => c.operation), ['/focus', '/text', '/keys']);
  assert.deepEqual(calls[1].query, { path: target.path, nodeId: target.nodeId, text: 'test input' });
  assert.equal((await send('keys', { keys: ['Tab', 'invalid'] })).status, 400);
  protocolVersion = 2;
  assert.equal((await send('text', { text: 'must not reach guest' })).status, 503);
  assert.equal(calls.length, 3);
});

test('agent HTTP routes expose bounded queries and images; clicks keep Origin protection', async t => {
  const input = [];
  const image = new PNG({ width: 4, height: 3 });
  image.data.fill(255);
  const identity = { uuid: 'id', name: 'VM', instance: '1', absolutePointer: true };
  const server = createServer({ defaultVm: 'VM', guestAgentsFile: '.runtime/nonexistent-test-config.json' }, {
    identity: async () => identity,
    capture: async () => ({ identity, buffer: PNG.sync.write(image) }),
    click: async (...args) => { input.push(args); return { sent: true }; },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(base + '/api/agent/tree?depth=9')).status, 400);
  assert.equal((await fetch(base + '/api/agent/tree?path=../0')).status, 400);
  assert.equal((await fetch(base + '/api/agent/tree?depth=0')).status, 503);
  const capabilities = await (await fetch(base + '/api/agent/capabilities')).json();
  assert.equal(capabilities.accessibility.configured, false);
  assert.equal(capabilities.screenshot.available, true);
  const shot = await (await fetch(base + '/api/agent/screenshot?x=1&y=1&width=2&height=1')).json();
  assert.equal(shot.width, 2);
  const png = await fetch(base + shot.imageUrl);
  assert.equal(png.headers.get('content-type'), 'image/png');
  assert.equal(png.headers.get('cache-control'), 'no-store');
  assert.equal(PNG.sync.read(Buffer.from(await png.arrayBuffer())).height, 1);
  const body = JSON.stringify({ vm: 'VM', screenshotId: shot.screenshotId, x: 1, y: 0 });
  const options = { method: 'POST', body, headers: { 'Content-Type': 'application/json' } };
  assert.equal((await fetch(base + '/api/agent/click', options)).status, 403);
  assert.equal(input.length, 0);
  options.headers.Origin = base;
  for (const route of ['focus', 'text', 'keys']) {
    const invalid = { ...options, body: JSON.stringify({ vm: 'VM', path: '/' }) };
    assert.equal((await fetch(base + '/api/agent/' + route, { ...invalid, headers: { 'Content-Type': 'application/json' } })).status, 403);
    assert.equal((await fetch(base + '/api/agent/' + route, invalid)).status, 400);
  }
  assert.equal((await fetch(base + '/api/agent/click', options)).status, 200);
  assert.deepEqual(input[0].slice(2), [2, 1, 'left']);
  assert.equal((await fetch(base + '/api/agent/click', options)).status, 409);
  assert.equal((await fetch(base + shot.imageUrl)).status, 404);
  assert.equal((await fetch(base + '/agent-guide')).status, 200);
});
