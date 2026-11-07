#!/usr/bin/env bash
#
# Installs and configures coturn (STUN + TURN) on Ubuntu 22.04 / 24.04.
#
# Run it on the VPS, from the coturn/ folder of this repository:
#
#   sudo TURN_USER=webrtcuser TURN_PASSWORD='ChooseALongPassword' ./setup-coturn.sh
#
# Optional variables:
#   TURN_USER      TURN username              (default: webrtcuser)
#   TURN_PASSWORD  TURN password              (default: a random one, printed at the end)
#   PUBLIC_IP      public IPv4 of this server (default: detected automatically)
#   REALM          authentication realm       (default: webrtc-project)
#   DRY_RUN=1      only write the config file to TARGET and change nothing else
#   TARGET         where the config is written (default: /etc/turnserver.conf)
#
# User name, password and realm may contain only letters, digits and . _ -

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEMPLATE="$SCRIPT_DIR/turnserver.conf"
TARGET="${TARGET:-/etc/turnserver.conf}"
DRY_RUN="${DRY_RUN:-0}"
TURN_USER="${TURN_USER:-webrtcuser}"
REALM="${REALM:-webrtc-project}"
GENERATED_PASSWORD=0

die() { echo "Error: $*" >&2; exit 1; }
step() { echo; echo "==> $*"; }

[[ -f "$TEMPLATE" ]] || die "config template not found: $TEMPLATE"
if [[ "$DRY_RUN" != "1" && $EUID -ne 0 ]]; then
  die "run this script as root, for example: sudo ./setup-coturn.sh"
fi

if [[ -z "${TURN_PASSWORD:-}" ]]; then
  TURN_PASSWORD="$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 20)"
  GENERATED_PASSWORD=1
fi
for value in "$TURN_USER" "$TURN_PASSWORD" "$REALM"; do
  [[ "$value" =~ ^[A-Za-z0-9._-]+$ ]] || die "user, password and realm may contain only letters, digits and . _ -"
done

# 1. Install coturn
if [[ "$DRY_RUN" != "1" ]]; then
  step "Installing coturn"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq coturn curl
fi

# 2. Work out the public and private IP of this machine. Cloud VMs usually
#    have only a private address on the network card, and the public address
#    is mapped to it by the provider. coturn needs both in that case.
step "Detecting IP addresses"
if [[ -z "${PUBLIC_IP:-}" ]]; then
  PUBLIC_IP="$(curl -4 -fsS --max-time 5 https://api.ipify.org || curl -4 -fsS --max-time 5 https://ifconfig.me || true)"
fi
[[ "$PUBLIC_IP" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || die "could not detect the public IP. Run again with PUBLIC_IP=<your public IP>"

PRIVATE_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i <= NF; i++) if ($i == "src") { print $(i + 1); exit }}' || true)"
if [[ -n "$PRIVATE_IP" && "$PRIVATE_IP" != "$PUBLIC_IP" ]]; then
  EXTERNAL_IP="$PUBLIC_IP/$PRIVATE_IP"
else
  EXTERNAL_IP="$PUBLIC_IP"
fi
echo "Public IP:   $PUBLIC_IP"
echo "Private IP:  ${PRIVATE_IP:-unknown}"
echo "external-ip: $EXTERNAL_IP"

# 3. Write the config. Placeholders are replaced only on lines that are not
#    comments, so the password is never copied into a comment.
step "Writing $TARGET"
RENDERED="$(mktemp)"
trap 'rm -f "$RENDERED"' EXIT
sed \
  -e '/^[[:space:]]*#/!{' \
  -e "s|__EXTERNAL_IP__|$EXTERNAL_IP|g" \
  -e "s|__REALM__|$REALM|g" \
  -e "s|__TURN_USER__|$TURN_USER|g" \
  -e "s|__TURN_PASSWORD__|$TURN_PASSWORD|g" \
  -e '}' \
  "$TEMPLATE" > "$RENDERED"

if grep -v '^[[:space:]]*#' "$RENDERED" | grep -q '__[A-Z_]*__'; then
  die "the config still contains an unfilled placeholder"
fi

if [[ "$DRY_RUN" == "1" ]]; then
  install -m 600 "$RENDERED" "$TARGET"
  echo "Dry run: wrote $TARGET and changed nothing else."
  exit 0
fi

if [[ -f "$TARGET" ]]; then
  cp "$TARGET" "$TARGET.bak.$(date +%s)"
  echo "Existing config saved as $TARGET.bak.*"
fi
# The service runs as the "turnserver" user, so that group must be able to read it.
install -m 640 -o root -g turnserver "$RENDERED" "$TARGET"
install -d -m 750 -o turnserver -g turnserver /var/log/turnserver

if [[ -f /etc/default/coturn ]]; then
  sed -i 's/^#\?[[:space:]]*TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn
fi

# 4. Firewall on this machine. Only touches ufw if it is already active, so
#    it can never lock you out of SSH. Cloud firewalls (security groups) are
#    separate and must be opened in the provider's web console.
step "Firewall"
if command -v ufw > /dev/null && ufw status | grep -q "Status: active"; then
  ufw allow 3478/udp
  ufw allow 3478/tcp
  ufw allow 49152:65535/udp
  echo "ufw rules added."
else
  echo "ufw is not active, nothing changed on this machine."
fi

# 5. Start the service
step "Starting coturn"
systemctl enable coturn > /dev/null 2>&1 || true
systemctl restart coturn
sleep 2
if ! systemctl is-active --quiet coturn; then
  journalctl -u coturn --no-pager -n 30 || true
  die "coturn did not start. The log above shows why."
fi
systemctl --no-pager --lines=0 status coturn || true

step "Done"
cat <<EOF
coturn is running.

  STUN URL:   stun:$PUBLIC_IP:3478
  TURN URLs:  turn:$PUBLIC_IP:3478?transport=udp
              turn:$PUBLIC_IP:3478?transport=tcp
  Username:   $TURN_USER
  Password:   $TURN_PASSWORD
  Realm:      $REALM

Next:
  1. Open these ports in the CLOUD firewall (security group) as well:
       UDP 3478, TCP 3478, UDP 49152-65535
  2. Test with the Trickle ICE page (see Phase 9 in the README).
EOF
if [[ "$GENERATED_PASSWORD" == "1" ]]; then
  echo
  echo "The password above was generated for you. Save it now; it is also stored in $TARGET."
fi