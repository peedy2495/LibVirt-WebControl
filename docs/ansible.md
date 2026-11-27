# Ansible-Task-Snippets

Für Semaphore gibt es die eigenständige Rolle [ansible-webview-access](https://github.com/peedy2495/ansible-webview-access). Sie ist im Entwicklungs-Playbook `sem_desktops_ubuntu2204/desktop-software-all.yml` über den Tag `webview-access` regulär aktiviert. Für optionale Einbindung in anderen Playbooks kann zusätzlich `never` gesetzt werden. Die Rolle enthält den Gast-Helper selbst und benötigt keinen zusätzlichen Checkout dieses App-Repositories auf dem Controller.

Die Dateien unter [`deploy/ansible`](../deploy/ansible/) lassen sich in bestehende Playbooks oder Rollen übernehmen. Sie verwenden ausschließlich `ansible.builtin` und zielen bei den Paketnamen auf Debian/Ubuntu mit systemd. Beispiel für ansible-core ab 2.15; Installation von Ansible selbst erfolgt auf dem Deployment-Controller.

| Datei | Zweck |
|---|---|
| `guest-tasks.yml` | Gastpakete, AT-SPI-Helfer, Token, TLS, Bind-Adresse und systemd-Dienst |
| `guest-handlers.yml` | Gastdienst bei Code-, Konfigurations- oder Zertifikatsänderungen neu starten |
| `accessibility-tasks.yml` | Toolkit-Accessibility für Desktop und Debian/Ubuntu-GDM aktivieren; wird von `guest-tasks.yml` importiert |
| `host-tasks.yml` | libvirt-Client, Node-Prüfung, npm-Abhängigkeiten und bestehende App-Konfiguration |
| `host-agent-tasks.yml` | Token und Zertifikat aus einer Gast-VM an den App-Host übertragen |
| `host-handlers.yml` | Optional den vorhandenen App-Dienst nach `npm ci` neu starten |
| `example.yml` / `inventory.example.yml` | Aufteilung in Gast- und Host-Play mit generischen Variablen |

## Übernehmen

```yaml
# Im Gast-Play (become: true, gather_facts: true)
tasks:
  - ansible.builtin.import_tasks: /pfad/LibVirt-WebControl/deploy/ansible/guest-tasks.yml
handlers:
  - ansible.builtin.import_tasks: /pfad/LibVirt-WebControl/deploy/ansible/guest-handlers.yml
```

```yaml
# Im App-Host-Play (nach Deployment des Checkouts; become: true, gather_facts: true)
tasks:
  - ansible.builtin.import_tasks: /pfad/LibVirt-WebControl/deploy/ansible/host-tasks.yml
handlers:
  - ansible.builtin.import_tasks: /pfad/LibVirt-WebControl/deploy/ansible/host-handlers.yml
```

Die weiteren YAML-Dateien beim Kopieren zusammenhalten: `host-tasks.yml` bindet `host-agent-tasks.yml` relativ ein. Gast-Play zuerst ausführen, damit Credentials vor der Host-Anbindung vorhanden sind. Die Gast-Handler laufen regulär am Ende des ersten Plays; es werden keine fremden Deployment-Handler vorzeitig geflusht.

Beispiel-Inventar anpassen und dann:

```sh
ansible-playbook -i inventory.yml deploy/ansible/example.yml --syntax-check
ansible-playbook -i inventory.yml deploy/ansible/example.yml
```

## Variablen

Gast:

```yaml
lw_source_dir: /controller/checkout/LibVirt-WebControl
lw_agent_address: 192.0.2.10
lw_install_spice_vdagent: true
# Nur zum ausdrücklichen Erneuern auf true setzen, danach wieder entfernen:
# lw_rotate_agent_certificate: true
```

`lw_source_dir` ist ein Pfad auf dem Ansible-Controller, aus dem `guest/agent.py` und die Service-Unit kopiert werden. Im Beispiel-Playbook wird er aus `playbook_dir` abgeleitet. Der Dienst bindet nur an `lw_agent_address`, Port 17890. Die Adresse muss im Gast vorhanden und vom App-Host erreichbar sein. Bestehende Firewall-Regeln gegebenenfalls um TCP 17890 vom App-Host ergänzen; die Snippets ändern keine Firewall-Policy.

App-Host:

```yaml
lw_app_dir: /opt/libvirt-webcontrol
lw_app_user: webcontrol
lw_app_group: webcontrol
lw_node_bin: /usr/bin/node
lw_npm_bin: /usr/bin/npm
lw_libvirt_uri: qemu:///system
lw_app_service: libvirt-webcontrol.service
lw_app_service_scope: system  # oder user für eine bestehende Benutzer-Unit
lw_app_config:               # optional; nur diese config.json-Felder überschreiben
  libvirtUri: qemu:///system
  port: 6080
lw_guest_links:
  - id: desktop01
    vm: VM-NAME-OR-UUID
    guest: desktop_vm
    address: 192.0.2.10
```

`guest` bezeichnet den **Inventory-Hostnamen**, nicht den libvirt-VM-Namen. `vm` ist der tatsächliche Name oder die UUID in libvirt. `id` ist ein eindeutiger Dateiname aus Buchstaben, Ziffern, `_` und `-`; jede VM braucht eine eigene ID. Die `address` muss zum Zertifikat und zur Bind-Adresse des Gasts passen. Die Transfer-Tasks unterstützen auch IPv6-Adressen in der Host-Zuordnung.

Der aktuelle Projektstand muss bereits auf dem App-Host liegen und für den App-Benutzer schreibbar sein. Benutzer und Gruppe, Node.js ≥ 20, npm und ein eventuell vorhandener App-Dienst werden aus deinem Deployment übernommen. Die Snippets ändern weder Node-Paketquellen noch Benutzerrechte oder libvirt-Konfiguration. Sie prüfen den Node-Stand und lesenden libvirt-Zugriff als App-Benutzer. Der App-Benutzer benötigt die passenden libvirt-Berechtigungen, z. B. durch deine bestehende Gruppen-/Polkit-Konfiguration.

Bei geänderter `package-lock.json` oder fehlendem `node_modules` wird `npm ci --omit=dev --ignore-scripts` ausgeführt. Ein Checksum-Marker unter `.runtime/` verhindert unnötige Wiederholungen. Wenn `lw_app_service` angegeben ist, startet der Handler den vorhandenen Dienst anschließend neu. Für `scope: user` muss der zugehörige systemd-Benutzermanager bereits laufen; der Handler setzt dessen D-Bus-Umgebung. Für andere Prozessmanager den Handler im eigenen Deployment ersetzen. Das Deployen neuer App-Quelldateien und deren Neustart gehört weiterhin in deinen bestehenden Deploy-Ablauf.

`lw_app_config` ist optional. Seine Felder werden in die vorhandene `config.json` eingemischt, andere Einstellungen bleiben erhalten. Eine Änderung benachrichtigt ebenfalls den App-Neustart-Handler. Die Credential-Zuordnung wird in diesen Snippets am Standardpfad `.runtime/guest-agents.json` geschrieben; falls du `guestAgentsFile` abweichend konfiguriert hast, passe diesen Zielpfad in den Host-Tasks an.

## Erhaltene und verwaltete Konfiguration

- Gastpakete: `python3`, `python3-gi`, `gir1.2-atspi-2.0`, `at-spi2-core`, `dbus-user-session`, `dconf-cli`, `util-linux`, `openssl`; optional `spice-vdagent` für Auflösungsänderungen.
- Gastdateien: `/usr/local/lib/libvirt-webcontrol/agent.py`, `/etc/systemd/system/libvirt-webcontrol-agent.service`, `/etc/libvirt-webcontrol/agent.env`, `agent.token`, `agent.key`, `agent.crt`.
- Der Token wird **einmalig** kryptografisch zufällig erzeugt und danach erhalten. Es werden keine bestehenden Zugangsdaten unbemerkt rotiert.
- Der TLS-Schlüssel bleibt erhalten. Das selbstsignierte Zertifikat wird bei fehlendem Zertifikat, neuem Schlüssel, geändertem IP-SAN, weniger als 30 Tagen Restlaufzeit oder expliziter Rotation erneuert.
- Hostseitig werden Token und Zertifikat nach `.runtime/agents/<id>/` übertragen, mit Verzeichnisrechten 0700 und Dateirechten 0600. Private TLS-Schlüssel verlassen den Gast nicht. `no_log: true` und `diff: false` unterdrücken Credential-Ausgaben. Ansible verarbeitet die Werte im Controller-Speicher und ggf. in seinen geschützten temporären Dateien; die Snippets legen dort keine dauerhaften Credential-Dateien an.
- `.runtime/guest-agents.json` wird zusammengeführt: angegebene VM-Einträge aktualisiert, andere bestehende Einträge erhalten. Entfernte Inventory-Einträge werden nicht automatisch aus der App-Konfiguration gelöscht. Die App liest die Zuordnung pro Anfrage, dafür ist kein Neustart nötig.
- Toolkit-Accessibility wird standardmäßig als dconf-Vorgabe mit Sperre aktiviert. Das lädt Accessibility-Module, startet aber keinen Screenreader. In der Rolle steuert dies `webview_access_enable_toolkit_accessibility`, in den Snippets `lw_enable_toolkit_accessibility` (jeweils Standard `true`). `false` entfernt nur die vier von diesen Tasks verwalteten Vorgabe-/Sperrdateien; Benutzerpräferenzen und die Profilreferenz bleiben erhalten.
- Desktop: `/etc/dconf/db/local.d/95-webview-access` samt Sperrdatei; ein bestehendes Benutzerprofil wird erhalten und um `system-db:local` ergänzt. Ein fehlendes Profil wird mit `user-db:user` angelegt. Bestehende grafische Sitzungen müssen für die neue Profilstruktur gegebenenfalls neu angemeldet werden.
- Die kompilierte Datenbank `/etc/dconf/db/local` wird ausdrücklich auf `root:root`, Modus `0644` gesetzt. Das gilt sowohl für bestehende Dateien als auch nach jedem Compile-Handler: Unter einer gehärteten umask kann `dconf update` sonst eine für Desktopbenutzer unlesbare Datenbank erzeugen.
- Debian/Ubuntu-GDM mit `/usr/share/gdm/generate-config`: eigene Vorgabe und Sperrdatei unter `/usr/share/gdm/dconf/`. Der Handler führt zusätzlich zu `dconf update` diesen Generator aus. Ein reines `dconf update` erzeugt GDMs Datenbank `/var/lib/gdm3/greeter-dconf-defaults` nicht. Die Tasks starten GDM nicht neu und melden keine Benutzer ab.
- UI-Automation anderer Betriebssysteme, Firewall-Regeln und virtuelle VM-Hardware werden nicht umgestellt. Pixelklicks benötigen ein absolutes Eingabegerät wie ein USB-Tablet.

SSH/Ansible werden nur für das Deployment benötigt. Im Betrieb nutzt die App HTTPS mit Bearer-Token und Zertifikatsprüfung bzw. libvirt/QMP für Screenshots und Klicks. Das Beispiel-Inventar hält SSH-ControlMaster-Verbindungen mit Keepalive während längerer Deployments offen.

`--check` eignet sich hier zur Vorschau der Datei- und Paketänderungen. Laufzeitprüfungen, Credential-Transfers, Zertifikatserzeugung und Dienststarts werden dabei übersprungen; ein Check-Run ersetzt keinen echten Deployment-Test.
