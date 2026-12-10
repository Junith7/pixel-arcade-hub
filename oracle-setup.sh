#!/usr/bin/env bash
set -e

echo "=== Pixel Arcade Hub — Oracle Cloud Ubuntu Setup ==="

# 1. Install Node.js 20 LTS if missing
if ! command -v node >/dev/null 2>&1; then
  echo "[1/4] Installing Node.js 20..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
else
  echo "[1/4] Node.js already installed: $(node -v)"
fi

# 2. Install PM2 globally to keep server running 24/7
if ! command -v pm2 >/dev/null 2>&1; then
  echo "[2/4] Installing PM2..."
  sudo npm install -g pm2
else
  echo "[2/4] PM2 already installed"
fi

# 3. Open ports 3000, 80, 443 in Oracle Ubuntu iptables & ufw
echo "[3/4] Opening firewall ports (3000, 80, 443)..."
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 3000 -j ACCEPT || true
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT || true
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT || true
if command -v netfilter-persistent >/dev/null 2>&1; then
  sudo netfilter-persistent save || true
fi
if command -v ufw >/dev/null 2>&1 && sudo ufw status | grep -q "Status: active"; then
  sudo ufw allow 3000/tcp || true
  sudo ufw allow 80/tcp || true
  sudo ufw allow 443/tcp || true
fi

# 4. Start or restart Pixel Arcade Hub with PM2
echo "[4/4] Starting Pixel Arcade Hub on port 3000..."
pm2 delete pixel-arcade >/dev/null 2>&1 || true
PORT=3000 pm2 start server.js --name pixel-arcade
pm2 save
sudo env PATH=$PATH:/usr/bin pm2 startup systemd -u "$USER" --hp "$HOME" >/dev/null 2>&1 || true

PUBLIC_IP=$(curl -s ifconfig.me || hostname -I | awk '{print $1}')
echo ""
echo "✅ Pixel Arcade Hub is LIVE!"
echo "👉 Open in browser: http://${PUBLIC_IP}:3000"
echo "⚠️  Make sure OCI Console -> VCN -> Subnet -> Security List allows Ingress TCP 3000 (0.0.0.0/0)"
