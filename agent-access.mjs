import https from 'node:https';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PNG } from 'pngjs';

export class AgentError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export function integer(value, fallback, min, max) {
  if (value === undefined || value === null) value = fallback;
  if (!Number.isInteger(value) || value < min || value > max) throw new AgentError(`Ganzzahl zwischen ${min} und ${max} erforderlich.`);
  return value;
}
export function treeQuery(query) {
  const result = { path: query.path ?? '/', depth: integer(query.depth, 1, 0, 8), offset: integer(query.offset, 0, 0, 100000),
    limit: integer(query.limit, 20, 1, 100), maxNodes: integer(query.maxNodes, 100, 1, 500) };
  if (typeof result.path !== 'string' || result.path.length > 256 || !/^\/(?:\d+(?:\/\d+)*)?$/.test(result.path) || result.path.split('/').length > 33) throw new AgentError('Ungültiger Accessibility-Pfad.');
  if (query.nodeId !== undefined) {
    if (typeof query.nodeId !== 'string' || !/^[a-f0-9]{24}$/.test(query.nodeId)) throw new AgentError('Ungültige nodeId.');
    result.nodeId = query.nodeId;
  }
  return result;
}
const keyNames = new Set(['Tab', 'Return', 'Escape', 'space', 'BackSpace', 'Delete', 'Home', 'End', 'Left', 'Up', 'Right', 'Down', 'Page_Up', 'Page_Down', ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`)]);
export function interactionQuery(operation, input) {
  if (!['focus', 'text', 'keys'].includes(operation)) throw new AgentError('Unbekannte Accessibility-Eingabe.');
  const target = treeQuery({ path: input.path, nodeId: input.nodeId, depth: 0 });
  if (!target.nodeId) throw new AgentError('Objektkennung aus einem frischen Teilbaum erforderlich.');
  const result = { path: target.path, nodeId: target.nodeId };
  if (operation === 'text') {
    if (typeof input.text !== 'string' || Buffer.byteLength(input.text) > 1024 || input.text.includes('\0')) throw new AgentError('text muss eine Zeichenfolge mit höchstens 1024 UTF-8-Bytes ohne NUL sein.');
    result.text = input.text;
  }
  if (operation === 'keys') {
    if (!Array.isArray(input.keys) || input.keys.length < 1 || input.keys.length > 12) throw new AgentError('keys benötigt 1 bis 12 Tastennamen oder Tastenkombinationen.');
    for (const key of input.keys) {
      if (typeof key !== 'string' || key.length > 64) throw new AgentError('Ungültige Tastenkombination.');
      const parts = key.split('+'), name = parts.pop();
      if (!keyNames.has(name) || new Set(parts).size !== parts.length || parts.some(p => !['Ctrl', 'Alt', 'Shift', 'Super'].includes(p))) throw new AgentError('Nicht unterstützte Taste oder Modifikatortaste.');
    }
    result.keys = input.keys;
  }
  return result;
}
export function decodeScreen(buffer) {
  let width, height;
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    width = buffer.readUInt32BE(16); height = buffer.readUInt32BE(20);
    if (!width || !height || width * height > 16 * 1024 * 1024) throw new AgentError('Screenshot-Auflösung zu groß.');
    return PNG.sync.read(buffer);
  }
  let cursor = 0;
  function token() {
    while (cursor < buffer.length) {
      if (buffer[cursor] === 35) { while (cursor < buffer.length && buffer[cursor] !== 10) cursor++; }
      else if ([9, 10, 13, 32].includes(buffer[cursor])) cursor++;
      else break;
    }
    const start = cursor;
    while (cursor < buffer.length && ![9, 10, 13, 32].includes(buffer[cursor])) cursor++;
    return buffer.toString('ascii', start, cursor);
  }
  if (token() !== 'P6') throw new AgentError('Screenshot-Format wird nicht unterstützt (PNG oder PPM/P6 erwartet).');
  width = Number(token()); height = Number(token());
  if (token() !== '255' || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > 16 * 1024 * 1024) throw new AgentError('Ungültiger PPM-Screenshot.');
  cursor += buffer[cursor] === 13 && buffer[cursor + 1] === 10 ? 2 : 1;
  if (buffer.length - cursor !== width * height * 3) throw new AgentError('Unvollständiger PPM-Screenshot.');
  const png = new PNG({ width, height });
  for (let source = cursor, target = 0; target < png.data.length; source += 3, target += 4) {
    buffer.copy(png.data, target, source, source + 3); png.data[target + 3] = 255;
  }
  return png;
}

export function createAgentAccess(config, libvirt, root, { now = Date.now } = {}) {
  const frames = new Map();
  let captures = 0;
  async function settings(vm) {
    let agents;
    try { agents = JSON.parse(await readFile(path.resolve(root, config.guestAgentsFile || '.runtime/guest-agents.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw new AgentError('Gastagent-Konfiguration konnte nicht gelesen werden.', 503); }
    const identity = await libvirt.identity(vm);
    return agents[identity.uuid] || agents[identity.name] || null;
  }
  async function guest(vm, operation, query) {
    const agent = await settings(vm);
    if (!agent) throw new AgentError('Kein Accessibility-Gastdienst für diese VM konfiguriert. Screenshot-Fallback ist separat verfügbar.', 503);
    const url = new URL(agent.url);
    if (url.protocol !== 'https:' || url.username || url.password || !['', '/'].includes(url.pathname) || url.search || url.hash) throw new AgentError('Gastdienst benötigt eine HTTPS-Basisadresse ohne Zugangsdaten.', 503);
    let token, ca;
    try { [token, ca] = await Promise.all([readFile(path.resolve(root, agent.tokenFile), 'utf8'), readFile(path.resolve(root, agent.caFile))]); }
    catch { throw new AgentError('Gastdienst-Zertifikat oder Token nicht lesbar.', 503); }
    if (!/^[a-f0-9]{64}$/.test(token.trim())) throw new AgentError('Ungültiger Gastdienst-Token.', 503);
    const body = Buffer.from(JSON.stringify(query));
    return new Promise((resolve, reject) => {
      const request = https.request(new URL(`/${operation}`, url), { method: 'POST', ca,
        headers: { Authorization: `Bearer ${token.trim()}`, 'Content-Type': 'application/json', 'Content-Length': body.length } }, response => {
        let length = 0;
        const chunks = [];
        response.on('data', chunk => {
          length += chunk.length;
          if (length > 2 * 1024 * 1024) response.destroy(new Error('Gastantwort zu groß.'));
          else chunks.push(chunk);
        });
        response.on('error', () => reject(new AgentError('Gastantwort abgebrochen oder zu groß.', 502)));
        response.on('end', () => {
          try {
            const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if ([401, 403].includes(response.statusCode)) return reject(new AgentError('Gastdienst-Authentifizierung fehlgeschlagen.', 503));
            if (response.statusCode !== 200) return reject(new AgentError(result.error || 'Gastdienst-Fehler.', response.statusCode));
            resolve(result);
          } catch { reject(new AgentError('Ungültige JSON-Antwort des Gastdiensts.', 502)); }
        });
      });
      request.setTimeout(15000, () => request.destroy());
      request.on('error', error => reject(new AgentError(`Gastdienst nicht erreichbar oder TLS-Prüfung fehlgeschlagen (${error.code || 'timeout'}).`, 503)));
      request.end(body);
    });
  }
  function prune() {
    for (const [id, frame] of frames) if (frame.expiresAt <= now()) frames.delete(id);
    let bytes = [...frames.values()].reduce((sum, frame) => sum + frame.png.length, 0);
    while (frames.size > 8 || bytes > 32 * 1024 * 1024) { const id = frames.keys().next().value; bytes -= frames.get(id).png.length; frames.delete(id); }
  }
  return {
    async capabilities(vm) {
      const identity = await libvirt.identity(vm);
      const configured = !!await settings(vm);
      let health = null;
      if (configured) {
        try { health = await guest(vm, 'health', {}); }
        catch (error) { health = { available: false, error: error.message }; }
      }
      return { vm: identity.name, accessibility: { configured, provider: 'linux-atspi', transport: 'https', health },
        screenshot: { available: true, screen: 0, format: 'png' }, click: { available: identity.absolutePointer, requires: 'fresh screenshotId and absolute pointer device' } };
    },
    async tree(vm, query) { return { vm, ...await guest(vm, 'tree', treeQuery(query)) }; },
    async invoke(vm, input) {
      const query = treeQuery({ path: input.path, nodeId: input.nodeId, depth: 0 });
      if (!query.nodeId || typeof input.action !== 'string' || !input.action || input.action.length > 128) throw new AgentError('Pfad, nodeId und Accessibility-Aktionsname sind erforderlich.');
      if (!((await guest(vm, 'health', {})).protocolVersion >= 2)) throw new AgentError('Gastdienst für abgesicherte Accessibility-Aktionen auf die aktuelle Version aktualisieren.', 503);
      return { vm, ...await guest(vm, 'invoke', { path: query.path, nodeId: query.nodeId, action: input.action }) };
    },
    async interact(vm, operation, input) {
      const query = interactionQuery(operation, input);
      const health = await guest(vm, 'health', {});
      if (!(health.protocolVersion >= 3) || !health.operations?.includes(operation)) throw new AgentError('Gastdienst unterstützt diese Accessibility-Eingabe nicht; Protokollversion 3 erforderlich.', 503);
      return { vm, ...await guest(vm, operation, query) };
    },
    async screenshot(vm, region) {
      if (captures >= 2) throw new AgentError('Screenshot-Erstellung ausgelastet.', 429);
      captures++;
      try {
        const capture = await libvirt.capture(vm);
        const image = decodeScreen(capture.buffer);
        const screen = { width: image.width, height: image.height };
        const x = integer(region?.x, 0, 0, image.width - 1), y = integer(region?.y, 0, 0, image.height - 1);
        const width = integer(region?.width, image.width - x, 1, image.width - x), height = integer(region?.height, image.height - y, 1, image.height - y);
        const cropped = new PNG({ width, height });
        PNG.bitblt(image, cropped, x, y, width, height, 0, 0);
        const id = randomUUID(), expiresAt = now() + 30000;
        const metadata = { screenshotId: id, vm: capture.identity.name, width, height, screen, origin: { x, y }, coordinateSpace: 'image-pixels', capturedAt: now(), expiresAt,
          imageUrl: `/api/agent/screenshots/${id}.png` };
        const png = PNG.sync.write(cropped);
        if (png.length > 32 * 1024 * 1024) throw new AgentError('PNG überschreitet das Screenshot-Speicherlimit.', 413);
        frames.set(id, { ...metadata, identity: capture.identity, png });
        prune();
        return metadata;
      } finally { captures--; }
    },
    image(id) {
      prune();
      const frame = frames.get(id);
      if (!frame) throw new AgentError('Screenshot abgelaufen oder nicht vorhanden.', 404);
      return frame.png;
    },
    async click(vm, input) {
      prune();
      const frame = frames.get(input.screenshotId);
      if (!frame) throw new AgentError('Frischen Screenshot anfordern; screenshotId fehlt oder ist abgelaufen.', 409);
      if (now() - frame.capturedAt > 10000) throw new AgentError('Screenshot ist für Klicks älter als 10 Sekunden.', 409);
      const x = integer(input.x, undefined, 0, frame.width - 1), y = integer(input.y, undefined, 0, frame.height - 1);
      const button = input.button ?? 'left';
      if (!['left', 'middle', 'right'].includes(button)) throw new AgentError('Ungültige Maustaste.');
      const current = await libvirt.capture(vm);
      const size = decodeScreen(current.buffer);
      if (!frames.has(input.screenshotId) || now() - frame.capturedAt > 10000) throw new AgentError('Screenshot wurde bereits verwendet oder ist inzwischen zu alt.', 409);
      if (current.identity.uuid !== frame.identity.uuid || current.identity.instance !== frame.identity.instance || size.width !== frame.screen.width || size.height !== frame.screen.height) throw new AgentError('VM oder Auflösung hat sich geändert. Frischen Screenshot verwenden.', 409);
      frames.delete(input.screenshotId); // One screenshot authorizes one coordinate click.
      return { vm, screenshotId: input.screenshotId, ...await libvirt.click(vm, frame, x + frame.origin.x, y + frame.origin.y, button) };
    },
  };
}
