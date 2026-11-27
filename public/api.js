const $ = id => document.getElementById(id);
const endpoints = {
  vms: { method: 'GET', path: '/api/vms', description: 'Alle VMs mit Zustand und die konfigurierte Standard-VM auflisten.', response: 'Antwort: { defaultVm, vms: [{ name, state }] }' },
  vm: { method: 'GET', path: '/api/vm', description: 'Zustand, UUID, Firmware, Bootmenü-Einstellung, gespeicherten RAM-Zustand und erlaubte Aktionen lesen.', response: 'Antwort: { vm: { name, uuid, state, persistent, managedSave, firmware, bootMenu: { enabled, timeout, supported, pending }, actions } }' },
  console: { method: 'GET', path: '/api/console', description: 'Prüft, ob die laufende VM einen unterstützten lokalen SPICE-Zugang anbietet. Öffnet keine Bildschirmverbindung.', response: 'Antwort: { available: true }' },
  action: { method: 'POST', path: '/api/action', description: 'Eine VM-Aktion ausführen. Die Vorlage kann im JSON-Editor angepasst werden; allein der gesendete JSON-Body bestimmt die Ziel-VM und Aktion.', response: 'Antwort: { vm: … } mit den anschließend gelesenen VM-Details.' },
  boot: { method: 'POST', path: '/api/boot-menu', description: 'Die dauerhafte BIOS-/UEFI-Eingabe-Einstellung speichern. Ziel-VM und enabled werden aus dem JSON-Body gelesen.', response: 'Antwort: { vm: … } mit den aktualisierten VM-Details.' },
  agent: { method: 'GET', path: '/api/agent/capabilities', description: 'Konfiguration und Erreichbarkeit des Accessibility-Gastdienstes sowie Screenshot- und Klickunterstützung prüfen.', response: 'Antwort: { vm, accessibility, screenshot, click }' },
  tree: { method: 'GET', path: '/api/agent/tree', description: 'Einen live gelesenen, begrenzten Accessibility-Teilbaum anfordern. Es wird kein vollständiger Tree vorgeladen oder gecacht.', response: 'Antwort: { vm, provider, session, path, depth, root, nodes, partial, capturedAt, cache }. Jeder Knoten enthält path, id, role, name, childCount und ggf. bounds, actions, children, nextOffset, truncated.' },
  screenshot: { method: 'GET', path: '/api/agent/screenshot', description: 'Screenshot von Bildschirm 0 anfordern. Die Antwort enthält einen PNG-Link; mit einem Klick auf das Vorschaubild können Koordinaten für einen API-Klick vorbereitet werden.', response: 'Antwort: { screenshotId, vm, width, height, screen, origin, imageUrl, coordinateSpace, capturedAt, expiresAt }. Ein tatsächlicher Klick benötigt eine eigene POST-Anfrage.' },
  invoke: { method: 'POST', path: '/api/agent/action', description: 'Accessibility-Aktion anhand des Pfades, der Objektkennung und eines vom Knoten angebotenen Aktionsnamens ausführen.', response: 'Antwort: { vm, invoked, path, nodeId, action }' },
  focus: { method: 'POST', path: '/api/agent/focus', description: 'Ein sichtbares, aktiviertes Accessibility-Element fokussieren. path und nodeId aus einem frischen Teilbaum verwenden; der Knoten muss focus in operations anbieten.', response: 'Antwort: { vm, operation, focused, path, nodeId }' },
  text: { method: 'POST', path: '/api/agent/text', description: 'Den Inhalt eines editierbaren Elements über AT-SPI ersetzen (höchstens 1024 UTF-8-Bytes). Der eingegebene Text wird nicht in der Antwort wiederholt. Dies kann auch ein Passwortfeld betreffen.', response: 'Antwort: { vm, operation, written, path, nodeId }' },
  keys: { method: 'POST', path: '/api/agent/keys', description: 'Das Ziel fokussieren und 1–12 Tasteneingaben über AT-SPI senden (X11). Beispiel: Tab, Return, Shift+Tab oder Ctrl+Alt+Delete. Tastatursteuerung ist keine direkte Objektaktion.', response: 'Antwort: { vm, operation, sent, events, transport, path, nodeId }' },
  click: { method: 'POST', path: '/api/agent/click', description: 'Koordinatenbasiert klicken, auch auf nicht zugängliche Elemente. Frische screenshotId und Bildpixel verwenden. Dies löst einen echten Klick aus.', response: 'Antwort: { vm, screenshotId, sent, x, y, button }. x und y in der Antwort sind absolute Gastpixel.' },
};
let screenshot;
let point;
function endpoint() { return endpoints[$('endpoint').value]; }
function requestUrl() {
  const url = new URL(endpoint().path, location.origin);
  if (endpoint().method === 'GET' && $('endpoint').value !== 'vms' && $('vm').value) url.searchParams.set('vm', $('vm').value);
  if ($('endpoint').value === 'tree') {
    url.searchParams.set('path', $('tree-path').value);
    if ($('tree-id').value) url.searchParams.set('nodeId', $('tree-id').value);
    for (const [param, id] of [['depth', 'tree-depth'], ['offset', 'tree-offset'], ['limit', 'tree-limit'], ['maxNodes', 'tree-nodes']]) url.searchParams.set(param, $(id).value);
  }
  if ($('endpoint').value === 'screenshot') for (const key of ['x', 'y', 'width', 'height']) {
    const value = $(`crop-${key}`).value;
    if (value !== '') url.searchParams.set(key, value);
  }
  return url;
}
const quote = text => "'" + text.replaceAll("'", "'\"'\"'") + "'";
function updateCurl() {
  const spec = endpoint();
  const parts = ['curl -i', quote(requestUrl().href)];
  if (spec.method === 'POST') parts.push('-X POST', '-H ' + quote('Content-Type: application/json'), '-H ' + quote(`Origin: ${location.origin}`), '--data-raw ' + quote($('request-body').value));
  $('curl').textContent = parts.join(' \\\n  ');
}
function updateRequest() {
  const key = $('endpoint').value;
  const spec = endpoint();
  $('description').textContent = spec.description;
  $('response-description').textContent = spec.response;
  $('vm-field').hidden = key === 'vms';
  $('action-field').hidden = key !== 'action';
  $('boot-field').hidden = key !== 'boot';
  $('tree-fields').hidden = key !== 'tree';
  $('crop-fields').hidden = key !== 'screenshot';
  $('body-field').hidden = spec.method !== 'POST';
  const body = { vm: $('vm').value || 'VM-NAME' };
  if (key === 'action') {
    body.action = $('action').value;
    if (['reset', 'destroy'].includes(body.action)) body.confirmed = true;
  }
  if (key === 'boot') body.enabled = $('enabled').value === 'true';
  if (key === 'invoke') Object.assign(body, { path: '/0/1', nodeId: 'ID-AUS-DEM-TREE', action: 'click' });
  if (['focus', 'text', 'keys'].includes(key)) Object.assign(body, { path: '/0/1', nodeId: 'ID-AUS-DEM-TREE' });
  if (key === 'text') body.text = 'Beispieltext';
  if (key === 'keys') body.keys = ['Tab'];
  if (key === 'click') Object.assign(body, { vm: screenshot?.vm || body.vm, screenshotId: screenshot?.screenshotId || 'SCREENSHOT-ID', x: point?.x || 0, y: point?.y || 0, button: 'left' });
  $('request-body').value = JSON.stringify(body, null, 2);
  $('request-url').value = requestUrl().href;
  const ws = new URL('/console', location.origin);
  ws.protocol = 'ws:';
  ws.searchParams.set('vm', $('vm').value || 'VM-NAME');
  $('ws-url').textContent = ws.href;
  const consoleUrl = new URL('/', location.origin);
  if ($('vm').value) consoleUrl.searchParams.set('vm', $('vm').value);
  $('open-console').href = consoleUrl.href;
  updateCurl();
}
for (const id of ['endpoint', 'action', 'enabled']) $(id).addEventListener('change', updateRequest);
$('vm').addEventListener('input', updateRequest);
for (const id of ['tree-path', 'tree-id', 'tree-depth', 'tree-offset', 'tree-limit', 'tree-nodes', 'crop-x', 'crop-y', 'crop-width', 'crop-height']) $(id).addEventListener('input', updateRequest);
$('request-body').addEventListener('input', updateCurl);
$('reset-body').addEventListener('click', updateRequest);
$('copy-curl').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('curl').textContent); $('copy-curl').textContent = 'Kopiert'; }
  catch { $('copy-curl').textContent = 'Bitte Beispiel manuell kopieren'; }
});
$('request-form').addEventListener('submit', async event => {
  event.preventDefault();
  const spec = endpoint();
  const url = requestUrl();
  const options = { method: spec.method };
  try {
    if (spec.method === 'POST') {
      const body = JSON.parse($('request-body').value);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Ein JSON-Objekt ist erforderlich.');
      if (spec.path === '/api/action' && ['reset', 'destroy'].includes(body.action)) {
        if (!window.confirm(`VM „${body.vm}“ wirklich ${body.action === 'reset' ? 'hart zurücksetzen' : 'hart ausschalten'}? Nicht gespeicherte Daten können verloren gehen.`)) {
          $('result-status').textContent = 'Abgebrochen. Keine Anfrage gesendet.';
          $('result-status').dataset.error = 'false';
          return;
        }
      }
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    $('send').disabled = true;
    $('result-status').textContent = 'Anfrage läuft …';
    $('result-status').dataset.error = 'false';
    $('response').textContent = '';
    $('response-headers').textContent = '';
    const start = performance.now();
    const response = await fetch(url, options);
    const text = await response.text();
    $('result-status').textContent = `${spec.method} ${url.pathname}${url.search} · HTTP ${response.status} ${response.statusText} · ${Math.round(performance.now() - start)} ms`;
    $('result-status').dataset.error = String(!response.ok);
    try {
      const result = JSON.parse(text);
      $('response').textContent = JSON.stringify(result, null, 2);
      if (spec.path === '/api/agent/screenshot' && response.ok) {
        screenshot = result; point = undefined;
        $('screenshot-preview').hidden = false;
        $('screenshot-image').src = result.imageUrl;
        $('screenshot-note').textContent = `${result.width} × ${result.height} Gastpixel · Klickreferenz 10 Sekunden gültig. Bild anklicken, um eine Anfrage vorzubereiten.`;
        $('screenshot-point').textContent = '';
        $('prepare-click').disabled = true;
      }
    }
    catch { $('response').textContent = text; }
    $('response-headers').textContent = [...response.headers].map(([key, value]) => `${key}: ${value}`).join('\n');
  } catch (error) {
    $('result-status').textContent = error.message;
    $('result-status').dataset.error = 'true';
  } finally { $('send').disabled = false; }
});
$('screenshot-image').addEventListener('click', event => {
  if (!screenshot) return;
  const rect = event.currentTarget.getBoundingClientRect();
  point = { x: Math.max(0, Math.min(screenshot.width - 1, Math.floor((event.clientX - rect.left) * screenshot.width / rect.width))),
    y: Math.max(0, Math.min(screenshot.height - 1, Math.floor((event.clientY - rect.top) * screenshot.height / rect.height))) };
  $('screenshot-point').textContent = `Ausgewählt: x=${point.x}, y=${point.y}. Noch kein Klick an die VM gesendet.`;
  $('prepare-click').disabled = false;
});
$('prepare-click').addEventListener('click', () => {
  $('endpoint').value = 'click';
  updateRequest();
  $('request-body').focus();
});
updateRequest();
try {
  const response = await fetch('/api/vms');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  for (const vm of result.vms) {
    const option = document.createElement('option');
    option.value = vm.name;
    option.label = vm.state;
    $('vm-list').append(option);
  }
  // Never replace an edited VM name or JSON draft when the initial lookup finishes.
  $('vm-note').textContent = `${result.vms.length} VMs verfügbar. Namen eingeben oder aus den Vorschlägen wählen.${result.defaultVm ? ` Standard: ${result.defaultVm}.` : ''}`;
} catch (error) { $('vm-note').textContent = `VM-Liste nicht verfügbar: ${error.message}`; }
