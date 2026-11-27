# Optionaler WebView-Testnutzer

Nur für Entwicklungstests: Das PXE-Autoinstall-Pattern `http/autoinstall/jammy/ubuntu2204_desktop_efi_hardened_22043.yaml` enthält einen Cloud-init-Helfer zur optionalen Benutzeranlage.

## Aktivierung

Die Kernelzeile des GRUB-Eintrags für das passende 22.04.3-Desktop-Pattern enthält für die Entwicklung:

```text
webview-user=1
```

Der Parameter ist ausschließlich in diesem Entwicklungs-Eintrag dauerhaft gesetzt. Zum Deaktivieren dort entfernen oder auf `webview-user=0` ändern. Ohne Parameter oder mit `webview-user=0` werden weder Konto noch GDM-Anmeldekonfiguration angelegt. Bei mehrfacher Angabe gilt der letzte Wert. Andere Werte werden abgewiesen. Andere GRUB-Einträge bleiben unverändert.

Cloud-init liest die erhaltene Installer-Kernelzeile aus `/var/log/installer/cmdline`; das Pattern schreibt diese Datei bereits während der Installation. Die normale Kernelzeile des installierten Systems benötigt den Parameter nicht.

## Verhalten

- Benutzer `webview`, UID **990**, eigenes Home `/home/webview` und eigene primäre Gruppe.
- Keine zusätzlichen Gruppen, keine sudo-Regel und keine SSH-Schlüssel.
- Passwort gesperrt; es wird kein leeres Passwort als allgemeiner Anmeldeweg freigegeben.
- GDM meldet den Benutzer über seinen Autologin-PAM-Dienst automatisch an.
- AccountsService erhält `SystemAccount=false`, damit die UID unter 1000 als grafischer Benutzer verwendet werden kann.
- Die vorhandene cloud-init-Neustartkonfiguration bleibt erhalten. Die automatische Anmeldung greift beim nächsten Boot; der Helfer startet GDM nicht selbst neu.
- Der nachgelagerte `rmLocalUsers`-Dienst entfernt nur UIDs von 1000 bis 64000. UID 990 wird dadurch nicht gelöscht.
- Ist UID 990 bereits anderweitig belegt oder existiert ein inkompatibles Konto/Home/Gruppe, bricht die Einrichtung ab, statt fremde Daten zu übernehmen.
- Ohne Opt-in werden vor dem Abbruch weder Benutzer abgefragt noch Programme ausgeführt oder Anmelde-Dateien geschrieben. Der nicht aktivierte Helfer selbst liegt weiterhin als Cloud-init-Datei im Zielsystem.

Das Flag steuert die **Erstellung während der Installation**. Es ist kein Laufzeitschalter zum Löschen eines bereits angelegten Nutzers. Auch Bildschirmsperre und GNOME-Sitzungseinstellungen bleiben unverändert; automatische Anmeldung ist nicht mit automatischer Entsperrung gleichzusetzen.

## Quellen und Prüfung

Die getestete Quelle ist [`deploy/cloud-init/webview-development-user.py`](../deploy/cloud-init/webview-development-user.py). Im PXE-Pattern ist derselbe Inhalt unter `autoinstall.user-data.write_files` eingebettet und wird über `runcmd` ausgeführt. Bei Änderungen beide Kopien synchron halten.

```sh
python3 -m unittest discover -s test -p 'test_*.py'
```

Die Ansible-Rolle `ansible-webview-access` installiert weiterhin nur den Gastdienst. Sie erstellt diesen Entwicklungsnutzer nicht und aktiviert das PXE-Flag nicht.
