import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { createServer } from '../server.mjs';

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
  assert.equal((await fetch(base + '/api/agent/click', options)).status, 200);
  assert.deepEqual(input[0].slice(2), [2, 1, 'left']);
  assert.equal((await fetch(base + '/api/agent/click', options)).status, 409);
  assert.equal((await fetch(base + shot.imageUrl)).status, 404);
  assert.equal((await fetch(base + '/agent-guide')).status, 200);
});
