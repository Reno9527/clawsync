#!/bin/bash
#
# VPS 日志服务全自动部署脚本
#
# 用法:
#   curl -sL <this-script-url> | sudo bash -s -- --domain log.example.com --log-dir /var/log/myapp
#   或:
#   sudo ./setup.sh --domain log.example.com --log-dir /var/log/myapp
#   sudo ./setup.sh --ip 203.0.113.10 --log-dir /data/logs --port 8443
#
# 参数:
#   --domain <域名>       使用域名（自动申请 Let's Encrypt 证书）
#   --ip <IP>             使用 IP（自动生成自签名证书），不指定则自动检测
#   --log-dir <路径>      日志文件目录（不存在会自动创建）
#   --port <端口>         HTTPS 端口（默认 443）
#   --token <token>       自定义 Token（不指定则自动生成）
#

set -euo pipefail

# ============================================================
# 参数解析
# ============================================================
DOMAIN=""
IP=""
LOG_DIR=""
PORT=443
TOKEN=""

while [[ $# -gt 0 ]]; do
  case $1 in
    --domain)  DOMAIN="$2";  shift 2 ;;
    --ip)      IP="$2";      shift 2 ;;
    --log-dir) LOG_DIR="$2"; shift 2 ;;
    --port)    PORT="$2";    shift 2 ;;
    --token)   TOKEN="$2";   shift 2 ;;
    -h|--help)
      sed -n '3,13p' "$0"
      exit 0 ;;
    *) echo "未知参数: $1"; exit 1 ;;
  esac
done

if [ -z "$LOG_DIR" ]; then
  echo "❌ 必须指定 --log-dir <日志目录路径>"
  echo "   用法: sudo $0 --domain example.com --log-dir /path/to/logs"
  exit 1
fi

# 确定服务域名/IP
if [ -n "$DOMAIN" ]; then
  SERVER_NAME="$DOMAIN"
  USE_LETSENCRYPT=true
elif [ -n "$IP" ]; then
  SERVER_NAME="$IP"
  USE_LETSENCRYPT=false
else
  SERVER_NAME=$(hostname -I 2>/dev/null | awk '{print $1}' || curl -s4 ifconfig.me)
  USE_LETSENCRYPT=false
  echo "ℹ️  未指定 --domain 或 --ip，自动检测 IP: $SERVER_NAME"
fi

# Token：优先用命令行参数 → 其次复用已有凭据 → 最后生成新的
CONFIG_DIR="/etc/vps-log-sync"
CREDENTIALS_FILE="$CONFIG_DIR/credentials"
NGINX_CONF="/etc/nginx/sites-available/vps-logs"

if [ -z "$TOKEN" ] && [ -f "$CREDENTIALS_FILE" ]; then
  TOKEN=$(grep '^TOKEN=' "$CREDENTIALS_FILE" | cut -d= -f2)
  if [ -n "$TOKEN" ]; then
    echo "ℹ️  复用已有 Token"
  fi
fi

if [ -z "$TOKEN" ]; then
  TOKEN=$(openssl rand -hex 32)
  echo "ℹ️  已生成新 Token"
fi

echo ""
echo "========================================="
echo "  VPS 日志服务 - 全自动部署"
echo "========================================="
echo "  服务地址:  $SERVER_NAME:$PORT"
echo "  日志目录:  $LOG_DIR"
echo "  证书方式:  $([ "$USE_LETSENCRYPT" = true ] && echo 'Let'\''s Encrypt' || echo '自签名')"
echo "========================================="
echo ""

# ============================================================
# 1. 系统依赖
# ============================================================
echo "[1/6] 安装系统依赖..."

export DEBIAN_FRONTEND=noninteractive

if ! command -v nginx &>/dev/null; then
  apt-get update -qq
  apt-get install -y -qq nginx >/dev/null
  echo "  ✅ nginx 已安装"
else
  echo "  ✅ nginx 已存在"
fi

if [ "$USE_LETSENCRYPT" = true ] && ! command -v certbot &>/dev/null; then
  apt-get update -qq
  apt-get install -y -qq certbot python3-certbot-nginx >/dev/null
  echo "  ✅ certbot 已安装"
fi

# ============================================================
# 2. 创建日志目录 & 确保 nginx 可访问
# ============================================================
echo "[2/6] 准备日志目录..."

if [ ! -d "$LOG_DIR" ]; then
  mkdir -p "$LOG_DIR"
  echo "  ✅ 已创建目录: $LOG_DIR"
else
  echo "  ✅ 目录已存在: $LOG_DIR"
fi

# nginx 以 www-data 运行，需要 o+x 权限遍历每一级父目录
# 例如 /root/.openclaw/data → 需要 /root, /root/.openclaw, /root/.openclaw/data 都有 o+x
CURRENT=""
IFS='/' read -ra PARTS <<< "$LOG_DIR"
for part in "${PARTS[@]}"; do
  [ -z "$part" ] && continue
  CURRENT="$CURRENT/$part"
  if [ -d "$CURRENT" ]; then
    PERMS=$(stat -c "%a" "$CURRENT" 2>/dev/null || stat -f "%Lp" "$CURRENT" 2>/dev/null)
    # 检查 "other" 是否有 execute(traverse) 权限
    OTHER_X=$((PERMS % 10 & 1))
    if [ "$OTHER_X" -eq 0 ]; then
      chmod o+x "$CURRENT"
      echo "  ✅ 已添加遍历权限: $CURRENT (o+x)"
    fi
  fi
done

# 确保日志文件可读
chmod -R o+rX "$LOG_DIR"
echo "  ✅ 文件权限已设置"

# ============================================================
# 3. TLS 证书
# ============================================================
echo "[3/6] 配置 TLS 证书..."

if [ "$USE_LETSENCRYPT" = true ]; then
  # 先写一个临时的 HTTP server 块给 certbot 做验证
  cat > "$NGINX_CONF" << TMPEOF
server {
    listen 80;
    server_name $DOMAIN;
    location / { return 200 'ok'; }
}
TMPEOF
  ln -sf "$NGINX_CONF" /etc/nginx/sites-enabled/vps-logs
  nginx -t -q && systemctl reload nginx

  certbot certonly --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email -q
  CERT_PATH="/etc/letsencrypt/live/$DOMAIN/fullchain.pem"
  KEY_PATH="/etc/letsencrypt/live/$DOMAIN/privkey.pem"
  echo "  ✅ Let's Encrypt 证书已签发"
else
  CERT_DIR="/etc/nginx/certs"
  CERT_PATH="$CERT_DIR/vps-logs-cert.pem"
  KEY_PATH="$CERT_DIR/vps-logs-key.pem"

  if [ ! -f "$CERT_PATH" ]; then
    mkdir -p "$CERT_DIR"
    openssl req -x509 -newkey rsa:2048 -nodes \
      -keyout "$KEY_PATH" \
      -out "$CERT_PATH" \
      -days 3650 \
      -subj "/CN=$SERVER_NAME" 2>/dev/null
    echo "  ✅ 自签名证书已生成（10 年有效期）"
  else
    echo "  ✅ 证书已存在，跳过"
  fi
fi

# ============================================================
# 4. Nginx 配置
# ============================================================
echo "[4/6] 写入 Nginx 配置..."

cat > "$NGINX_CONF" << EOF
server {
    listen ${PORT} ssl;
    server_name ${SERVER_NAME};

    ssl_certificate     ${CERT_PATH};
    ssl_certificate_key ${KEY_PATH};
    ssl_protocols       TLSv1.2 TLSv1.3;

    # 文件列表接口（JSON 格式，供插件 diff 对比）
    location = /logs/ {
        alias ${LOG_DIR}/;

        if (\$http_authorization != "Bearer ${TOKEN}") {
            return 403;
        }

        add_header Cache-Control "no-cache, no-store, must-revalidate";
        add_header Pragma "no-cache";
        autoindex on;
        autoindex_format json;
    }

    # 文件下载接口
    location /logs/ {
        alias ${LOG_DIR}/;

        if (\$http_authorization != "Bearer ${TOKEN}") {
            return 403;
        }

        limit_except GET {
            deny all;
        }

        add_header Cache-Control "no-cache, no-store, must-revalidate";
        add_header Pragma "no-cache";
        default_type text/plain;
        charset utf-8;
        autoindex off;
    }
}
EOF

ln -sf "$NGINX_CONF" /etc/nginx/sites-enabled/vps-logs

# 移除默认站点避免端口冲突
if [ "$PORT" = "443" ] && [ -f /etc/nginx/sites-enabled/default ]; then
  rm -f /etc/nginx/sites-enabled/default
fi

echo "  ✅ Nginx 配置已写入"

# ============================================================
# 5. 启动服务
# ============================================================
echo "[5/6] 启动 Nginx..."

nginx -t -q
systemctl enable nginx -q
systemctl reload nginx
echo "  ✅ Nginx 已重载"

# 防火墙放行
if command -v ufw &>/dev/null && ufw status | grep -q "active"; then
  ufw allow "$PORT/tcp" >/dev/null 2>&1
  echo "  ✅ 防火墙已放行端口 $PORT"
fi

# ============================================================
# 6. 保存凭据 & 输出结果
# ============================================================
echo "[6/6] 保存配置..."

mkdir -p "$CONFIG_DIR"
cat > "$CREDENTIALS_FILE" << EOF
# VPS 日志同步服务凭据 - 生成时间: $(date -Iseconds)
# 此文件仅 root 可读

SERVER_URL=https://${SERVER_NAME}$([ "$PORT" != "443" ] && echo ":${PORT}" || echo "")
TOKEN=${TOKEN}
LOG_DIR=${LOG_DIR}
EOF

chmod 600 "$CREDENTIALS_FILE"
echo "  ✅ 凭据已保存到 $CREDENTIALS_FILE (仅 root 可读)"

# ============================================================
# 输出
# ============================================================
BASE_URL="https://${SERVER_NAME}$([ "$PORT" != "443" ] && echo ":${PORT}" || echo "")"

echo ""
echo "========================================="
echo "  部署完成"
echo "========================================="
echo ""
echo "  Obsidian 插件设置:"
echo "    VPS 地址:  $BASE_URL"
echo "    Token:     $TOKEN"
echo ""
echo "  验证命令:"
echo "    # 文件列表（应返回 JSON 数组）"
echo "    curl $([ "$USE_LETSENCRYPT" != true ] && echo "-k ")${BASE_URL}/logs/ -H 'Authorization: Bearer ${TOKEN}'"
echo ""
echo "  凭据文件:  $CREDENTIALS_FILE"
echo "========================================="
