import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { createAgentAccess, decodeScreen, treeQuery, interactionQuery } from '../agent-access.mjs';

test('object input validates bounded text and complete key sequences before contacting a guest', () => {
  const target = { path: '/0/2', nodeId: 'a'.repeat(24) };
  assert.deepEqual(interactionQuery('text', { ...target, text: 'ä' }), { ...target, text: 'ä' });
  assert.deepEqual(interactionQuery('keys', { ...target, keys: ['Shift+Tab', 'Return'] }).keys, ['Shift+Tab', 'Return']);
  for (const text of [null, 'a\0b', 'ä'.repeat(513)]) assert.throws(() => interactionQuery('text', { ...target, text }));
  for (const keys of [[], ['a'], ['Tab', 'invalid'], ['Ctrl+Ctrl+Tab'], ['Meta+Return'], Array(13).fill('Tab')]) assert.throws(() => interactionQuery('keys', { ...target, keys }));
  assert.throws(() => interactionQuery('focus', { path: '/' }));
});

test('tree query rejects unbounded traversal and malformed paths', () => {
  assert.deepEqual(treeQuery({ path: '/0/2', depth: 0 }), { path: '/0/2', depth: 0, offset: 0, limit: 20, maxNodes: 100 });
  for (const query of [{ depth: 9 }, { path: '../0' }, { maxNodes: 501 }, { offset: -1 }, { limit: 0 }, { depth: NaN }]) assert.throws(() => treeQuery(query));
});
test('PPM decoder preserves whitespace-valued first pixels and rejects oversized images', () => {
  const ppm = Buffer.concat([Buffer.from('P6\n# comment\n2 1\n255\n'), Buffer.from([10, 32, 13, 255, 0, 128])]);
  const decoded = decodeScreen(ppm);
  assert.deepEqual([...decoded.data], [10, 32, 13, 255, 255, 0, 128, 255]);
  assert.throws(() => decodeScreen(Buffer.from('P6\n99999 99999\n255\n')));
  assert.throws(() => decodeScreen(Buffer.from('P6\n2 2\n255\n')));
});
function screenFixture() {
  const png = new PNG({ width: 8, height: 6 });
  png.data.fill(255);
  let width = 8;
  let instance = '1';
  const calls = [];
  const libvirt = {
    async identity(vm) { return { name: vm, uuid: vm, instance, absolutePointer: true }; },
    async capture(vm) {
      const image = width === 8 ? png : new PNG({ width, height: 6 });
      return { buffer: PNG.sync.write(image), identity: await this.identity(vm) };
    },
    async click(...args) { calls.push(args); return { sent: true }; },
  };
  let time = 1000;
  return { calls, agents: createAgentAccess({}, libvirt, '/tmp/webcontrol-no-config', { now: () => time }),
    advance(ms) { time += ms; }, resize() { width = 10; }, restart() { instance = '2'; } };
}
test('cropped screenshots retain pixel coordinates and are consumed by one click', async () => {
  const f = screenFixture();
  const shot = await f.agents.screenshot('VM', { x: 2, y: 1, width: 4, height: 3 });
  assert.equal(PNG.sync.read(f.agents.image(shot.screenshotId)).width, 4);
  await f.agents.click('VM', { screenshotId: shot.screenshotId, x: 3, y: 2 });
  assert.deepEqual(f.calls[0].slice(2), [5, 3, 'left']);
  await assert.rejects(f.agents.click('VM', { screenshotId: shot.screenshotId, x: 0, y: 0 }), { status: 409 });
});
test('clicks reject out-of-bounds points, wrong VMs, changed resolution and restarted VMs', async () => {
  for (const change of ['bounds', 'vm', 'resolution', 'restart']) {
    const f = screenFixture(); const shot = await f.agents.screenshot('VM');
    if (change === 'resolution') f.resize();
    if (change === 'restart') f.restart();
    await assert.rejects(f.agents.click(change === 'vm' ? 'OTHER' : 'VM', { screenshotId: shot.screenshotId, x: change === 'bounds' ? 8 : 0, y: 0 }));
    assert.equal(f.calls.length, 0);
  }
});
test('screenshots expire and stale screenshots cannot trigger clicks', async () => {
  const f = screenFixture(); const shot = await f.agents.screenshot('VM');
  f.advance(10001);
  await assert.rejects(f.agents.click('VM', { screenshotId: shot.screenshotId, x: 0, y: 0 }), { status: 409 });
  assert.ok(f.agents.image(shot.screenshotId));
  f.advance(20000);
  assert.throws(() => f.agents.image(shot.screenshotId), { status: 404 });
});
test('no configured guest agent returns an explicit unavailability error', async () => {
  const f = screenFixture();
  await assert.rejects(f.agents.tree('VM', { depth: 0 }), { status: 503 });
});
