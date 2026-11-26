#!/bin/sh
set -eu
if [ "$(id -u)" -ne 0 ] || [ "$#" -ne 1 ]; then
  echo 'Usage: sudo sh guest/install.sh GUEST_IP' >&2
  exit 1
fi
agent_address=$1
python3 - "$agent_address" <<'PY'
import ipaddress, sys
ipaddress.ip_address(sys.argv[1])
import gi
gi.require_version('Atspi', '2.0')
PY
agent_source=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
install -d -m 755 /usr/local/lib/libvirt-webcontrol
install -d -m 700 /etc/libvirt-webcontrol
install -m 644 "$agent_source/agent.py" /usr/local/lib/libvirt-webcontrol/agent.py
install -m 644 "$agent_source/libvirt-webcontrol-agent.service" /etc/systemd/system/libvirt-webcontrol-agent.service
if [ ! -f /etc/libvirt-webcontrol/agent.token ]; then
  python3 - <<'PY'
import os, secrets
fd = os.open('/etc/libvirt-webcontrol/agent.token', os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, 'w') as output:
    output.write(secrets.token_hex(32) + '\n')
PY
fi
if [ ! -f /etc/libvirt-webcontrol/agent.crt ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
    -subj /CN=libvirt-webcontrol-agent -addext "subjectAltName=IP:$agent_address" \
    -keyout /etc/libvirt-webcontrol/agent.key -out /etc/libvirt-webcontrol/agent.crt >/dev/null 2>&1
fi
chmod 600 /etc/libvirt-webcontrol/agent.token /etc/libvirt-webcontrol/agent.key
printf 'WEB_CONTROL_BIND=%s\n' "$agent_address" > /etc/libvirt-webcontrol/agent.env
chmod 600 /etc/libvirt-webcontrol/agent.env
systemctl daemon-reload
systemctl enable libvirt-webcontrol-agent.service
systemctl restart libvirt-webcontrol-agent.service
echo 'Guest HTTPS agent installed. Certificate and token are in /etc/libvirt-webcontrol/.'
