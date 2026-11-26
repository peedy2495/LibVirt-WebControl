import test from 'node:test';
import assert from 'node:assert/strict';
import { fitScale, guestPoint, guestResolution, createGuestResize } from '../public/screen-fit.js';

test('fits a guest to the available height while retaining the entire image', () => {
  assert.equal(fitScale(1024, 768, 1600, 576), 0.75);
  assert.equal(fitScale(1920, 1080, 960, 800), 0.5);
  assert.equal(fitScale(640, 480, 1600, 960), 2);
  assert.equal(fitScale(0, 0, 1000, 700), 1);
});
test('maps pointer positions to guest pixels after shrinking and enlarging', () => {
  assert.deepEqual(guestPoint(1024, 768, { left: 300, top: 60, width: 768, height: 576 }, 684, 348), { x: 512, y: 384 });
  assert.deepEqual(guestPoint(640, 480, { left: 280, top: 50, width: 1280, height: 960 }, 920, 530), { x: 320, y: 240 });
});
test('clamps edge positions to valid guest pixels', () => {
  const rect = { left: 100, top: 50, width: 512, height: 384 };
  assert.deepEqual(guestPoint(1024, 768, rect, 99, 49), { x: 0, y: 0 });
  assert.deepEqual(guestPoint(1024, 768, rect, 612, 434), { x: 1023, y: 767 });
});
test('requests aligned dimensions and preserves native display for alignment padding', () => {
  assert.deepEqual(guestResolution(1003, 707), { width: 1000, height: 704 });
  assert.equal(guestResolution(0, 700), null);
  assert.equal(guestResolution(1000, 7), null);
  assert.equal(guestResolution(Infinity, 700), null);
  assert.equal(fitScale(1000, 704, 1003, 707), 1);
});
test('guest resize coalesces changes, deduplicates requests and isolates connections', () => {
  const tasks = new Map();
  let nextId = 0;
  let size = { width: 1003, height: 707 };
  const flush = () => { const callbacks = [...tasks.values()]; tasks.clear(); callbacks.forEach(fn => fn()); };
  const resize = createGuestResize(() => size, {
    schedule(fn, delay) { assert.equal(delay, 200); const id = ++nextId; tasks.set(id, fn); return id; },
    cancel(id) { tasks.delete(id); },
  });
  const calls = [];
  const client = { agent_connected: true, resize_window(...args) { calls.push(args); } };
  resize.queue();
  assert.equal(tasks.size, 0);
  resize.attach(client);
  resize.queue();
  resize.queue();
  assert.equal(tasks.size, 1);
  flush();
  assert.deepEqual(calls, [[0, 1000, 704, 32, 0, 0]]);
  resize.queue(); flush();
  assert.equal(calls.length, 1);
  size = { width: 1920, height: 1080 };
  resize.queue(); flush();
  assert.deepEqual(calls.at(-1), [0, 1920, 1080, 32, 0, 0]);
  size = { width: 1280, height: 720 };
  resize.queue();
  resize.reset(); flush();
  assert.equal(calls.length, 2);
  resize.attach(client); flush();
  assert.deepEqual(calls.at(-1), [0, 1280, 720, 32, 0, 0]);
  client.agent_connected = false;
  size = { width: 1600, height: 900 };
  resize.queue(); flush();
  assert.equal(calls.length, 3);
  client.agent_connected = true;
  resize.attach(client); flush();
  assert.deepEqual(calls.at(-1), [0, 1600, 896, 32, 0, 0]);
});
