import { SpiceMainConn, sendCtrlAltDel } from '/vendor/spice-html5/src/main.js';
import { fitScale, guestPoint, createGuestResize } from '/screen-fit.js';

const $ = id => document.getElementById(id);
let connection;
let generation = 0;
let vmInfo;
let busy = false;
let bootDirty = false;
let infoVersion = 0;
let selectionVersion = 0;
const stateLabels = { running: 'läuft', 'shut off': 'ausgeschaltet', paused: 'pausiert', 'in shutdown': 'wird heruntergefahren', crashed: 'abgestürzt', pmsuspended: 'Ruhezustand', blocked: 'blockiert' };
const bootHelp = $('boot-help');
const bootTip = $('boot-info');
let tipTimer;
function positionBootTip() {
  if (bootTip.hidden) return;
  const anchor = bootHelp.getBoundingClientRect();
  const width = bootTip.offsetWidth;
  const height = bootTip.offsetHeight;
  let left = anchor.right + 12;
  if (left + width > window.innerWidth - 12) left = anchor.left - width - 12;
  bootTip.style.left = `${Math.max(12, Math.min(left, window.innerWidth - width - 12))}px`;
  bootTip.style.top = `${Math.max(12, Math.min(anchor.top, window.innerHeight - height - 12))}px`;
}
function showBootTip() {
  clearTimeout(tipTimer);
  bootTip.hidden = false;
  positionBootTip();
}
function deferHideBootTip() {
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => {
    if (!bootHelp.matches(':hover, :focus-within') && !bootTip.matches(':hover')) bootTip.hidden = true;
  }, 150);
}
bootHelp.addEventListener('mouseenter', showBootTip);
bootHelp.addEventListener('mouseleave', deferHideBootTip);
bootHelp.addEventListener('focusin', showBootTip);
bootHelp.addEventListener('focusout', deferHideBootTip);
bootTip.addEventListener('mouseenter', showBootTip);
bootTip.addEventListener('mouseleave', deferHideBootTip);
window.addEventListener('resize', positionBootTip);
window.addEventListener('scroll', positionBootTip, true);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') { clearTimeout(tipTimer); bootTip.hidden = true; }
});
function status(text, error = false) {
  $('connection-status').textContent = text;
  $('connection-status').dataset.error = String(error);
}
const screen = $('spice-screen');
const guestResize = createGuestResize(() => ({ width: $('viewport').clientWidth, height: $('viewport').clientHeight }));
function fitScreen() {
  const canvas = screen.querySelector('canvas');
  const width = canvas?.width || 0;
  const height = canvas?.height || 0;
  const viewport = $('viewport');
  screen.style.width = `${width}px`;
  screen.style.height = `${height}px`;
  screen.style.transform = `scale(${fitScale(width, height, viewport.clientWidth, viewport.clientHeight)})`;
}
new ResizeObserver(() => { fitScreen(); guestResize.queue(); }).observe($('viewport'));
new MutationObserver(fitScreen).observe(screen, { childList: true, subtree: true, attributes: true, attributeFilter: ['width', 'height'] });
screen.addEventListener('mousemove', event => {
  const canvas = event.target;
  if (canvas.tagName !== 'CANVAS') return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const point = guestPoint(canvas.width, canvas.height, rect, event.clientX, event.clientY);
  // SPICE reads offsetX/Y; explicitly use guest pixels after CSS scaling.
  Object.defineProperties(event, { offsetX: { value: point.x, configurable: true }, offsetY: { value: point.y, configurable: true } });
}, true);
screen.addEventListener('mousemove', event => {
  const cursor = connection?.cursor?.spice_simulated_cursor;
  if (!cursor || event.target.tagName !== 'CANVAS') return;
  cursor.style.left = `${event.offsetX - cursor.spice_hot_x}px`;
  cursor.style.top = `${event.offsetY - cursor.spice_hot_y}px`;
});
async function api(url, body) {
  const response = await fetch(url, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Anfrage fehlgeschlagen.');
  return result;
}
function disconnect() {
  generation++;
  guestResize.reset();
  if (connection) {
    connection.onerror = () => {};
    connection.stop();
    connection = undefined;
  }
  $('spice-screen').replaceChildren();
  $('disconnect').textContent = 'Erneut verbinden';
  $('disconnect').disabled = !$('vm').value;
  $('ctrlaltdel').disabled = true;
  status('Getrennt');
}
async function connect() {
  disconnect();
  const attempt = generation;
  const vm = $('vm').value;
  if (!vm) return;
  $('disconnect').textContent = 'Verbinde …';
  $('disconnect').disabled = true;
  document.title = `${vm} · LibVirt WebControl`;
  const url = new URL(location.href);
  url.searchParams.set('vm', vm);
  history.replaceState(null, '', url);
  $('message-div').replaceChildren();
  status('Verbindung wird hergestellt …');
  try {
    await api(`/api/console?vm=${encodeURIComponent(vm)}`);
    if (attempt !== generation) return;
    connection = new SpiceMainConn({
      uri: `ws://${location.host}/console?vm=${encodeURIComponent(vm)}`,
      password: '', screen_id: 'spice-screen', message_id: 'message-div',
      onagent(client) {
        if (attempt === generation) guestResize.attach(client);
      },
      onsuccess() {
        if (attempt !== generation) return;
        status(`Verbunden: ${vm}`);
        $('disconnect').textContent = 'Trennen';
        $('disconnect').disabled = false;
        $('ctrlaltdel').disabled = false;
      },
      onerror(error) {
        if (attempt !== generation) return;
        disconnect();
        status(error?.message || 'Verbindung beendet. Bitte erneut verbinden.', true);
      },
    });
    $('disconnect').textContent = 'Trennen';
    $('disconnect').disabled = false;
  } catch (error) {
    if (attempt === generation) { disconnect(); status(error.message, true); }
  }
}
function controlStatus(text, error = false) {
  $('control-status').textContent = text;
  $('control-status').dataset.error = String(error);
}
function renderControls() {
  for (const button of document.querySelectorAll('[data-action]')) {
    button.disabled = busy || !vmInfo?.actions.includes(button.dataset.action);
  }
  $('vm').disabled = busy;
  $('refresh').disabled = busy;
  $('boot-menu').disabled = busy || !vmInfo?.bootMenu.supported || vmInfo?.managedSave;
  $('save-boot').disabled = $('boot-menu').disabled || !bootDirty;
  if (!vmInfo) return;
  $('vm-state').textContent = `${stateLabels[vmInfo.state] || vmInfo.state} · ${vmInfo.firmware}`;
  if (!bootDirty) $('boot-menu').checked = vmInfo.bootMenu.enabled;
  const notes = ['Aktivieren speichert 10 Sekunden Wartezeit. Gilt dauerhaft ab dem nächsten vollständigen Ausschalten und Starten. Je nach Firmware öffnet Esc oder F12 das Menü; automatisches Öffnen ist nicht garantiert.'];
  if (vmInfo.bootMenu.enabled) notes.push(vmInfo.bootMenu.timeout === null ? 'Gespeicherte Wartezeit: Firmware-Standard.' : `Gespeicherte Wartezeit: ${vmInfo.bootMenu.timeout / 1000} Sekunden.`);
  if (vmInfo.bootMenu.pending) notes.push('Änderung für den nächsten Kaltstart vorgemerkt.');
  if (!vmInfo.bootMenu.supported) notes.push('Diese VM unterstützt die Einstellung hier nicht (dauerhaft definierte x86-VM erforderlich).');
  if (vmInfo.managedSave) notes.push('Gespeicherter RAM-Zustand vorhanden: Starten setzt diesen fort. Bootmenü erst nach regulärem Herunterfahren ändern.');
  $('boot-info').textContent = notes.join(' ');
  positionBootTip();
  const option = [...$('vm').options].find(option => option.value === vmInfo.name);
  if (option) option.textContent = `${vmInfo.name} · ${stateLabels[vmInfo.state] || vmInfo.state}`;
}
async function refreshInfo() {
  const vm = $('vm').value;
  const version = ++infoVersion;
  try {
    const result = await api(`/api/vm?vm=${encodeURIComponent(vm)}`);
    if (version !== infoVersion || vm !== $('vm').value) return;
    vmInfo = result.vm;
    renderControls();
  } catch (error) {
    if (version !== infoVersion || vm !== $('vm').value) return;
    vmInfo = undefined;
    renderControls();
    $('vm-state').textContent = 'Status nicht verfügbar';
    controlStatus(error.message, true);
  }
}
async function selectVm() {
  selectionVersion++;
  disconnect();
  vmInfo = undefined;
  bootDirty = false;
  controlStatus('');
  renderControls();
  $('vm-state').textContent = 'Status wird geladen …';
  await Promise.all([refreshInfo(), connect()]);
}
$('vm').addEventListener('change', selectVm);
$('refresh').addEventListener('click', refreshInfo);
$('boot-menu').addEventListener('change', () => {
  bootDirty = $('boot-menu').checked !== vmInfo?.bootMenu.enabled;
  renderControls();
});
async function changeVm(endpoint, data, message) {
  if (busy) return;
  const vm = $('vm').value;
  const selected = selectionVersion;
  busy = true;
  infoVersion++;
  renderControls();
  controlStatus('Aktion wird ausgeführt …');
  try {
    const result = await api(endpoint, { vm, ...data });
    if (selected !== selectionVersion) return;
    vmInfo = result.vm;
    if (endpoint === '/api/boot-menu') bootDirty = false;
    controlStatus(message);
    if (data.action === 'start' && vmInfo.state === 'running') await connect();
    if (data.action === 'destroy') disconnect();
  } catch (error) {
    if (selected === selectionVersion) controlStatus(error.message, true);
  } finally {
    busy = false;
    renderControls();
    await refreshInfo();
  }
}
const actionMessages = {
  start: 'Start angefordert.', shutdown: 'Herunterfahren angefordert. Der Gast muss darauf reagieren.',
  reboot: 'Neustart angefordert. Der Gast muss darauf reagieren.', suspend: 'VM pausiert.',
  resume: 'VM fortgesetzt.', reset: 'VM hart zurückgesetzt.', destroy: 'VM hart ausgeschaltet.',
};
for (const button of document.querySelectorAll('[data-action]')) {
  button.addEventListener('click', () => {
    const action = button.dataset.action;
    const hard = ['reset', 'destroy'].includes(action);
    if (hard && !window.confirm(`„${$('vm').value}“ wirklich ${action === 'reset' ? 'hart zurücksetzen' : 'hart ausschalten'}? Nicht gespeicherte Daten können verloren gehen.`)) return;
    changeVm('/api/action', { action, confirmed: hard }, actionMessages[action]);
  });
}
$('save-boot').addEventListener('click', () => changeVm('/api/boot-menu', { enabled: $('boot-menu').checked }, 'BIOS-/UEFI-Eingabe-Einstellung gespeichert. Sie gilt ab dem nächsten vollständigen Ausschalten und Starten.'));
$('disconnect').addEventListener('click', () => { if (connection) disconnect(); else connect(); });
$('ctrlaltdel').addEventListener('click', () => { if (connection?.inputs) sendCtrlAltDel(connection); });
$('fullscreen').addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await $('viewport').requestFullscreen();
  } catch (error) { status(error.message, true); }
});
window.addEventListener('beforeunload', disconnect);
try {
  const { defaultVm, vms } = await api('/api/vms');
  if (!vms.length) throw new Error('Keine virtuellen Maschinen gefunden.');
  const selected = new URLSearchParams(location.search).get('vm') || defaultVm || vms[0].name;
  for (const vm of vms) {
    $('vm').add(new Option(`${vm.name} · ${stateLabels[vm.state] || vm.state}`, vm.name));
  }
  if (!vms.some(vm => vm.name === selected)) {
    $('vm').add(new Option(`${selected} · nicht gefunden`, selected));
  }
  $('vm').value = selected;
  await selectVm();
  setInterval(() => { if (!busy && !document.hidden) refreshInfo(); }, 4000);
} catch (error) { status(error.message, true); }
