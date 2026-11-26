import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createLibvirt } from '../libvirt.mjs';

function fake() {
  const events = [];
  let failPress = false;
  let screenshotFile;
  const client = createLibvirt('test:///default', async (_bin, args) => {
    const command = args[2];
    if (command === 'dumpxml') return { stdout: "<domain id='1'><name>VM</name><uuid>id</uuid><devices><input type='tablet' bus='usb'/></devices></domain>" };
    if (command === 'domstate') return { stdout: 'running' };
    if (command === 'qemu-monitor-command') {
      const data = JSON.parse(args.at(-1));
      assert.equal(data.execute, 'input-send-event');
      events.push(data.arguments.events);
      if (failPress && data.arguments.events[0]?.data.down === true) return { stdout: JSON.stringify({ error: { desc: 'rejected' } }) };
      return { stdout: '{"return":{}}' };
    }
    if (command === 'screenshot') {
      screenshotFile = args[args.indexOf('--file') + 1];
      await writeFile(screenshotFile, Buffer.concat([Buffer.from('P6\n1 1\n255\n'), Buffer.from([0, 0, 0])]));
      return { stdout: 'saved' };
    }
    throw new Error(command);
  });
  return { client, events, fail() { failPress = true; }, file: () => screenshotFile };
}
test('pixel clicks become absolute QMP coordinates followed by button release', async () => {
  const f = fake();
  const frame = { identity: { uuid: 'id', instance: '1' }, screen: { width: 1024, height: 768 } };
  await f.client.click('VM', frame, 1023, 767, 'left');
  assert.deepEqual(f.events[0], [{ type: 'abs', data: { axis: 'x', value: 32767 } }, { type: 'abs', data: { axis: 'y', value: 32767 } }]);
  assert.deepEqual(f.events[2], [{ type: 'btn', data: { button: 'left', down: false } }]);
  f.fail();
  await assert.rejects(f.client.click('VM', frame, 0, 0, 'left'), /rejected/);
  assert.equal(f.events.at(-1)[0].data.down, false);
});
test('screenshot temporary files are removed after capture', async () => {
  const f = fake(); const captured = await f.client.capture('VM');
  assert.equal(captured.identity.absolutePointer, true);
  assert.ok(captured.buffer.toString().startsWith('P6'));
  await assert.rejects(readFile(f.file()), { code: 'ENOENT' });
});
