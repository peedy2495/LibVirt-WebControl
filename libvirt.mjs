import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { XMLParser, XMLBuilder } from 'fast-xml-parser';
import { mkdir, mkdtemp, readFile, stat, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const execute = promisify(execFile);
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', parseTagValue: false });
const array = value => value ? (Array.isArray(value) ? value : [value]) : [];
const orderedOptions = { ignoreAttributes: false, preserveOrder: true, parseTagValue: false, trimValues: false, commentPropName: '#comment', cdataPropName: '#cdata' };
const orderedParser = new XMLParser(orderedOptions);
const orderedBuilder = new XMLBuilder(orderedOptions);
export function bootMenuXml(xml, enabled) {
  const tree = orderedParser.parse(xml);
  const os = tree.find(node => node.domain)?.domain.find(node => node.os)?.os;
  if (!os) throw new Error('Keine Firmware-Konfiguration gefunden.');
  let menu = os.find(node => node.bootmenu);
  if (!menu) { menu = { bootmenu: [] }; os.push(menu); }
  menu[':@'] = { ...menu[':@'], '@_enable': enabled ? 'yes' : 'no' };
  if (enabled) menu[':@']['@_timeout'] = '10000';
  return orderedBuilder.build(tree);
}
const actionStates = {
  start: ['shut off', 'crashed'], shutdown: ['running'], reboot: ['running'],
  suspend: ['running'], resume: ['paused'], reset: ['running'],
  destroy: ['running', 'paused', 'in shutdown', 'pmsuspended', 'crashed', 'blocked'],
};
export const vmActions = Object.keys(actionStates);

export function createLibvirt(uri, run = execute, { backupDir = path.resolve('.runtime/config-backups') } = {}) {
  const busy = new Set();
  async function virsh(...args) {
    return (await run('virsh', ['--connect', uri, ...args], {
      timeout: 8000, maxBuffer: 2 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' },
    })).stdout.trim();
  }
  async function domain(name) {
    if (!name || name.startsWith('-') || name.length > 256) throw new Error('Ungültiger VM-Name.');
    return parser.parse(await virsh('dumpxml', '--domain', name)).domain;
  }
  async function details(name) {
    const live = await domain(name);
    const [state, info] = await Promise.all([virsh('domstate', '--domain', name), virsh('dominfo', '--domain', name)]);
    const persistent = /^Persistent:\s+yes$/m.test(info);
    const saved = /^Managed save:\s+yes$/m.test(info);
    const dom = persistent ? parser.parse(await virsh('dumpxml', '--domain', name, '--inactive')).domain : live;
    const os = dom.os;
    const firmware = os?.firmware === 'efi' || os?.loader?.type === 'pflash' ? 'UEFI' : 'BIOS';
    const menu = os?.bootmenu;
    const activeMenu = live.os?.bootmenu;
    const bootMenuSupported = persistent && os?.type?.['#text'] === 'hvm' && ['x86_64', 'i686'].includes(os?.type?.arch);
    return {
      name: dom.name, uuid: dom.uuid, state, persistent, managedSave: saved, firmware,
      bootMenu: { enabled: menu?.enable === 'yes', timeout: menu?.timeout === undefined ? null : Number(menu.timeout), supported: bootMenuSupported,
        pending: !!live.id && (menu?.enable !== activeMenu?.enable || menu?.timeout !== activeMenu?.timeout) },
      actions: vmActions.filter(action => actionStates[action].includes(state) && !(action === 'start' && !persistent)),
    };
  }
  async function exclusive(name, work) {
    const current = await details(name);
    const key = current.uuid || current.name;
    if (busy.has(key)) throw new Error('Für diese VM läuft bereits eine Aktion.');
    busy.add(key);
    try { return await work(current); } finally { busy.delete(key); }
  }
  return {
    async identity(name) {
      const dom = await domain(name);
      if (!dom.id) throw new Error('Die VM läuft nicht.');
      return { name: dom.name, uuid: dom.uuid, instance: String(dom.id),
        absolutePointer: array(dom.devices?.input).some(device => device.type === 'tablet') };
    },
    async capture(name) {
      const before = await this.identity(name);
      const temporary = await mkdtemp(path.join(tmpdir(), 'webcontrol-screen-'));
      try {
        const filename = path.join(temporary, 'screen.ppm');
        await virsh('screenshot', '--domain', before.uuid, '--file', filename, '--screen', '0');
        if ((await stat(filename)).size > 64 * 1024 * 1024) throw new Error('Screenshot zu groß.');
        const buffer = await readFile(filename);
        const after = await this.identity(name);
        if (before.uuid !== after.uuid || before.instance !== after.instance) throw new Error('VM wurde während des Screenshots neu gestartet.');
        return { identity: after, buffer };
      } finally { await rm(temporary, { recursive: true, force: true }); }
    },
    async click(name, frame, x, y, button) {
      const current = await this.identity(name);
      if (current.uuid !== frame.identity.uuid || current.instance !== frame.identity.instance) throw new Error('VM wurde inzwischen neu gestartet.');
      if (!current.absolutePointer) throw new Error('Koordinatenklicks benötigen ein absolutes Eingabegerät (z. B. USB-Tablet).');
      if (await virsh('domstate', '--domain', current.uuid) !== 'running') throw new Error('Klicks benötigen eine laufende, nicht pausierte VM.');
      const command = async events => {
        const result = JSON.parse(await virsh('qemu-monitor-command', '--domain', current.uuid, '--cmd', JSON.stringify({ execute: 'input-send-event', arguments: { events } })));
        if (result.error) throw new Error(result.error.desc || 'QEMU hat die Eingabe abgelehnt.');
      };
      await command([
        { type: 'abs', data: { axis: 'x', value: Math.round(x * 32767 / Math.max(1, frame.screen.width - 1)) } },
        { type: 'abs', data: { axis: 'y', value: Math.round(y * 32767 / Math.max(1, frame.screen.height - 1)) } },
      ]);
      try { await command([{ type: 'btn', data: { button, down: true } }]); }
      finally { await command([{ type: 'btn', data: { button, down: false } }]); }
      return { sent: true, x, y, button };
    },
    details,
    async action(name, action, confirmed = false) {
      if (!vmActions.includes(action)) throw new Error('Unbekannte VM-Aktion.');
      if (['reset', 'destroy'].includes(action) && confirmed !== true) throw new Error('Diese Aktion muss ausdrücklich bestätigt werden.');
      return exclusive(name, async current => {
        if (!current.actions.includes(action)) throw new Error(`Aktion im Zustand „${current.state}“ nicht möglich.`);
        await virsh(action, '--domain', current.uuid || current.name);
        return details(name);
      });
    },
    async setBootMenu(name, enabled) {
      if (typeof enabled !== 'boolean') throw new Error('Bootmenü muss true oder false sein.');
      return exclusive(name, async current => {
        if (!current.bootMenu.supported) throw new Error('Bootmenü benötigt eine dauerhaft definierte x86-VM mit BIOS oder UEFI.');
        if (current.managedSave) throw new Error('Die VM hat einen gespeicherten RAM-Zustand. Diesen zuerst fortsetzen und die VM regulär herunterfahren.');
        const id = current.uuid || current.name;
        const original = await virsh('dumpxml', '--domain', id, '--inactive');
        const changed = bootMenuXml(original, enabled);
        // Keep the previous definition for manual recovery. Never alter disk or NVRAM contents.
        await mkdir(backupDir, { recursive: true, mode: 0o700 });
        await writeFile(path.join(backupDir, `${current.uuid || 'domain'}-${Date.now()}-${randomUUID()}.xml`), original, { mode: 0o600 });
        const temporary = await mkdtemp(path.join(tmpdir(), 'libvirt-webcontrol-'));
        try {
          const filename = path.join(temporary, 'domain.xml');
          await writeFile(filename, changed, { mode: 0o600 });
          if (original !== await virsh('dumpxml', '--domain', id, '--inactive')) throw new Error('VM-Konfiguration wurde zwischenzeitlich geändert. Bitte erneut versuchen.');
          await virsh('define', '--file', filename, '--validate');
        } finally { await rm(temporary, { recursive: true, force: true }); }
        return details(name);
      });
    },
    async list() {
      const names = (await virsh('list', '--all', '--name')).split('\n').filter(Boolean);
      return Promise.all(names.map(async name => ({ name, state: await virsh('domstate', '--domain', name) })));
    },
    async target(name) {
      const dom = await domain(name);
      if (!dom.id) throw new Error('Die VM läuft nicht. Bitte zuerst starten.');
      const graphics = array(dom.devices?.graphics).find(item => item.type === 'spice');
      if (!graphics) throw new Error('Diese VM bietet keine SPICE-Konsole.');
      const port = Number(graphics.port);
      const listen = array(graphics.listen).find(item => item.type === 'address');
      const host = listen?.address ?? graphics.listen;
      if (!['127.0.0.1', '::1', 'localhost'].includes(host)) {
        throw new Error('Es werden nur lokale SPICE-Konsolen unterstützt (Listen-Adresse 127.0.0.1).');
      }
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Kein aktiver SPICE-Port gefunden.');
      return { host, port };
    },
  };
}
