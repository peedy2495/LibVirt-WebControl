const $ = id => document.getElementById(id);
const endpoints = {
  vms: { method: 'GET', path: '/api/vms', description: 'Alle VMs mit Zustand und die konfigurierte Standard-VM auflisten.', response: 'Antwort: { defaultVm, vms: [{ name, state }] }' },
  vm: { method: 'GET', path: '/api/vm', description: 'Zustand, UUID, Firmware, Bootmenü-Einstellung, gespeicherten RAM-Zustand und erlaubte Aktionen lesen.', response: 'Antwort: { vm: { name, uuid, state, persistent, managedSave, firmware, bootMenu: { enabled, timeout, supported, pending }, actions } }' },
  console: { method: 'GET', path: '/api/console', description: 'Prüft, ob die laufende VM einen unterstützten lokalen SPICE-Zugang anbietet. Öffnet keine Bildschirmverbindung.', response: 'Antwort: { available: true }' },
  action: { method: 'POST', path: '/api/action', description: 'Eine VM-Aktion ausführen. Die Vorlage kann im JSON-Editor angepasst werden; allein der gesendete JSON-Body bestimmt die Ziel-VM und Aktion.', response: 'Antwort: { vm: … } mit den anschließend gelesenen VM-Details.' },
  boot: { method: 'POST', path: '/api/boot-menu', description: 'Die dauerhafte BIOS-/UEFI-Eingabe-Einstellung speichern. Ziel-VM und enabled werden aus dem JSON-Body gelesen.', response: 'Antwort: { vm: … } mit den aktualisierten VM-Details.' },
};
function endpoint() { return endpoints[$('endpoint').value]; }
function requestUrl() {
  const url = new URL(endpoint().path, location.origin);
  if (['vm', 'console'].includes($('endpoint').value) && $('vm').value) url.searchParams.set('vm', $('vm').value);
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
  $('body-field').hidden = spec.method !== 'POST';
  const body = { vm: $('vm').value || 'VM-NAME' };
  if (key === 'action') {
    body.action = $('action').value;
    if (['reset', 'destroy'].includes(body.action)) body.confirmed = true;
  }
  if (key === 'boot') body.enabled = $('enabled').value === 'true';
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
    try { $('response').textContent = JSON.stringify(JSON.parse(text), null, 2); }
    catch { $('response').textContent = text; }
    $('response-headers').textContent = [...response.headers].map(([key, value]) => `${key}: ${value}`).join('\n');
  } catch (error) {
    $('result-status').textContent = error.message;
    $('result-status').dataset.error = 'true';
  } finally { $('send').disabled = false; }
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
