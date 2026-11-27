import http from 'node:http';
import net from 'node:net';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { createLibvirt } from './libvirt.mjs';
import { createAgentAccess } from './agent-access.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const json = (res, code, value) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
};
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.md': 'text/plain; charset=utf-8' };
export function createServer(config, libvirt) {
  const agents = createAgentAccess(config, libvirt, root);
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!authorities().has(req.headers.host)) return json(res, 403, { error: 'Nur lokaler Zugriff erlaubt.' });
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'POST') {
        if (req.headers.origin !== `http://${req.headers.host}`) return json(res, 403, { error: 'Ungültige Herkunft der Anfrage.' });
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') return json(res, 415, { error: 'JSON erforderlich.' });
        if (!['/api/action', '/api/boot-menu', '/api/agent/action', '/api/agent/click', '/api/agent/focus', '/api/agent/text', '/api/agent/keys'].includes(url.pathname)) return json(res, 404, { error: 'Nicht gefunden.' });
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (Buffer.byteLength(body) > 4096) return json(res, 413, { error: 'Anfrage zu groß.' });
        }
        const input = JSON.parse(body);
        if (!input || typeof input.vm !== 'string') return json(res, 400, { error: 'VM-Name erforderlich.' });
        if (['/api/agent/focus', '/api/agent/text', '/api/agent/keys'].includes(url.pathname)) return json(res, 200, await agents.interact(input.vm, url.pathname.split('/').at(-1), input));
        if (url.pathname === '/api/agent/action') return json(res, 200, await agents.invoke(input.vm, input));
        if (url.pathname === '/api/agent/click') return json(res, 200, await agents.click(input.vm, input));
        const vm = url.pathname === '/api/action'
          ? await libvirt.action(input.vm, input.action, input.confirmed)
          : await libvirt.setBootMenu(input.vm, input.enabled);
        return json(res, 200, { vm });
      }
      if (req.method !== 'GET') return json(res, 405, { error: 'Methode nicht unterstützt.' });
      const vm = url.searchParams.get('vm') || config.defaultVm;
      if (url.pathname === '/api/agent/capabilities') return json(res, 200, await agents.capabilities(vm));
      if (url.pathname === '/api/agent/tree') {
        const query = {};
        for (const key of ['path', 'nodeId', 'depth', 'offset', 'limit', 'maxNodes']) {
          if (url.searchParams.has(key)) {
            const value = url.searchParams.get(key);
            query[key] = ['path', 'nodeId'].includes(key) ? value : (/^\d+$/.test(value) ? Number(value) : NaN);
          }
        }
        return json(res, 200, await agents.tree(vm, query));
      }
      if (url.pathname === '/api/agent/screenshot') {
        let region;
        if (['x', 'y', 'width', 'height'].some(key => url.searchParams.has(key))) {
          region = {};
          for (const key of ['x', 'y', 'width', 'height']) if (url.searchParams.has(key)) {
            const value = url.searchParams.get(key);
            region[key] = /^\d+$/.test(value) ? Number(value) : NaN;
          }
        }
        return json(res, 200, await agents.screenshot(vm, region));
      }
      const image = /^\/api\/agent\/screenshots\/([a-f0-9-]{36})\.png$/.exec(url.pathname);
      if (image) {
        const png = agents.image(image[1]);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length });
        return res.end(png);
      }
      if (url.pathname === '/api/vm') return json(res, 200, { vm: await libvirt.details(url.searchParams.get('vm') || config.defaultVm) });
      if (url.pathname === '/api/vms') return json(res, 200, { defaultVm: config.defaultVm, vms: await libvirt.list() });
      if (url.pathname === '/api/console') {
        await libvirt.target(url.searchParams.get('vm') || config.defaultVm);
        return json(res, 200, { available: true });
      }
      let filename;
      if (url.pathname.startsWith('/vendor/spice-html5/src/')) {
        filename = path.resolve(root, '.' + decodeURIComponent(url.pathname));
        if (!filename.startsWith(path.join(root, 'vendor/spice-html5/src/'))) return json(res, 403, { error: 'Ungültiger Pfad.' });
      } else {
        const files = {
          '/': 'index.html', '/app.js': 'app.js', '/screen-fit.js': 'screen-fit.js', '/style.css': 'style.css',
          '/api': 'api.html', '/api/': 'api.html', '/api.js': 'api.js', '/api.css': 'api.css',
          '/agent-guide': '../docs/agent-access.md',
        };
        if (!files[url.pathname]) return json(res, 404, { error: 'Nicht gefunden.' });
        filename = path.join(root, 'public', files[url.pathname]);
      }
      const content = await readFile(filename);
      res.writeHead(200, { 'Content-Type': types[path.extname(filename)] || 'application/octet-stream' });
      res.end(content);
    } catch (error) {
      json(res, error.status || (error.code === 'ENOENT' ? 404 : 400), { error: error.message });
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
  server.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => {});
    const reject = () => { if (!socket.destroyed) socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); };
    if (!authorities().has(req.headers.host) || req.headers.origin !== `http://${req.headers.host}`) return reject();
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/console') return reject();
    try {
      const target = await libvirt.target(url.searchParams.get('vm') || config.defaultVm);
      if (socket.destroyed) return;
      wss.handleUpgrade(req, socket, head, ws => {
        const tcp = net.connect(target);
        // Pause browser frames until TCP is connected; stream backpressure keeps memory bounded.
        ws.pause();
        tcp.setTimeout(10000, () => tcp.destroy(new Error('SPICE-Verbindungsaufbau fehlgeschlagen.')));
        tcp.on('connect', () => { tcp.setTimeout(0); ws.resume(); });
        tcp.on('data', data => {
          tcp.pause();
          if (ws.readyState === WebSocket.OPEN) ws.send(data, { binary: true }, error => {
            if (error) tcp.destroy(); else tcp.resume();
          });
          else tcp.destroy();
        });
        ws.on('message', (data, binary) => {
          if (!binary) { ws.close(1003, 'Binärdaten erforderlich.'); return; }
          if (!tcp.write(data)) ws.pause();
        });
        tcp.on('drain', () => ws.resume());
        tcp.on('error', () => ws.close(1011, 'SPICE-Verbindung fehlgeschlagen.'));
        tcp.on('close', () => ws.close(1000, 'SPICE-Verbindung beendet.'));
        ws.on('close', () => tcp.destroy());
        ws.on('error', () => tcp.destroy());
      });
    } catch { reject(); }
  });
  const authorities = () => {
    const port = server.address()?.port ?? config.port;
    return new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  };
  server.on('close', () => { for (const client of wss.clients) client.terminate(); wss.close(); });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8'));
  config.defaultVm = process.env.LIBVIRT_DEFAULT_VM ?? process.env.SPICE_DEFAULT_VM ?? config.defaultVm;
  config.libvirtUri = process.env.LIBVIRT_URI ?? process.env.SPICE_LIBVIRT_URI ?? config.libvirtUri;
  config.port = Number(process.env.PORT ?? config.port);
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) throw new Error('Ungültiger Port.');
  const server = createServer(config, createLibvirt(config.libvirtUri, undefined, { backupDir: path.join(root, '.runtime/config-backups') }));
  server.listen(config.port, '127.0.0.1', () => console.log(`LibVirt WebControl: http://127.0.0.1:${config.port}/?vm=${encodeURIComponent(config.defaultVm)}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  });
}
