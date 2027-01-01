#!/usr/bin/env bash
# Prepares a new Ubuntu 24.04 server for WhatsApp by QR. Run once as root; running it again is harmless.
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -yq ca-certificates curl gnupg unattended-upgrades

# Node 22, from NodeSource.
if ! node -v 2>/dev/null | grep -q '^v22\.'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -yq nodejs
fi

# cloudflared publishes the service without opening any port.
if ! command -v cloudflared >/dev/null; then
  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg -o /usr/share/keyrings/cloudflare-main.gpg
  echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" \
    > /etc/apt/sources.list.d/cloudflared.list
  apt-get update -q
  apt-get install -yq cloudflared
fi

id whatsapp >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin whatsapp

# 1 GB of swap, so a memory peak does not stop every number at once.
if [ ! -f /swapfile ]; then
  fallocate -l 1G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "Server ready: $(node -v), $(cloudflared --version)"
