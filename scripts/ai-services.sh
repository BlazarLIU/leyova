#!/usr/bin/env bash
# ==============================================================================
# Leyova 外部 AI 服务非 Docker 检测与一键部署脚本
# 用法:
#   ./scripts/ai-services.sh status
#   ./scripts/ai-services.sh deploy-openviking
#   ./scripts/ai-services.sh deploy-weknora-lite
#   ./scripts/ai-services.sh deploy-weknora-standard
# ==============================================================================
set -euo pipefail

CMD="${1:-status}"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVICES_DIR="${ROOT_DIR}/services"
WEKNORA_DIR="${SERVICES_DIR}/weknora"
WEKNORA_PORT="${WEKNORA_PORT:-18080}"
WEKNORA_DOCREADER_PORT="${WEKNORA_DOCREADER_PORT:-50051}"
OPENVIKING_PORT="${OPENVIKING_PORT:-1933}"
GO_LOCAL_DIR="${HOME}/.local/go"

export PATH="${GO_LOCAL_DIR}/bin:${HOME}/.local/bin:${PATH}"

has_cmd() { command -v "$1" >/dev/null 2>&1; }

check_port_http() {
  local url="$1"
  curl -fsS --max-time 2 "$url" >/dev/null 2>&1 && echo "true" || echo "false"
}

ensure_go() {
  if has_cmd go; then
    local ver
    ver="$(go version | awk '{print $3}' | sed 's/^go//')"
    if [[ "$(printf '%s\n' "1.26.0" "$ver" | sort -V | head -n1)" == "1.26.0" ]]; then
      echo "[go] 已就绪: $(go version)"
      return 0
    fi
  fi
  echo "[go] 正在安装 Go 1.26.0 至 ${GO_LOCAL_DIR}（无需 root/Docker）..."
  local arch="amd64"
  [[ "$(uname -m)" == "aarch64" ]] && arch="arm64"
  mkdir -p "${HOME}/.local"
  local tmp_tgz="${SERVICES_DIR}/go1.26.0.linux-${arch}.tar.gz"
  mkdir -p "${SERVICES_DIR}"
  curl -fsSL "https://go.dev/dl/go1.26.0.linux-${arch}.tar.gz" -o "${tmp_tgz}"
  rm -rf "${GO_LOCAL_DIR}"
  tar -C "${HOME}/.local" -xzf "${tmp_tgz}"
  rm -f "${tmp_tgz}"
  export PATH="${GO_LOCAL_DIR}/bin:${PATH}"
  echo "[go] 安装完成: $(go version)"
}

clone_or_update_weknora() {
  mkdir -p "${SERVICES_DIR}"
  if [[ -d "${WEKNORA_DIR}/.git" ]]; then
    echo "[weknora] 仓库已存在，更新代码..."
    git -C "${WEKNORA_DIR}" pull --ff-only || true
  else
    echo "[weknora] 正在克隆 https://github.com/Tencent/WeKnora.git ..."
    git clone --depth 1 https://github.com/Tencent/WeKnora.git "${WEKNORA_DIR}"
  fi
}

setup_docreader() {
  echo "[docreader] 配置 Python 依赖 (uv)..."
  if [[ -d "${WEKNORA_DIR}/docreader" ]]; then
    (cd "${WEKNORA_DIR}/docreader" && uv sync)
  fi
}

case "${CMD}" in
  status)
    echo "uv=$(has_cmd uv && echo yes || echo no)"
    echo "go=$(has_cmd go && go version | awk '{print $3}' || echo no)"
    echo "node=$(has_cmd node && node -v || echo no)"
    echo "pm2=$(has_cmd pm2 && echo yes || echo no)"
    echo "redis=$(has_cmd redis-server && echo yes || echo no)"
    echo "ollama=$(has_cmd ollama && echo yes || echo no)"
    echo "openviking_up=$(check_port_http "http://127.0.0.1:${OPENVIKING_PORT}/health")"
    echo "weknora_up=$(check_port_http "http://127.0.0.1:${WEKNORA_PORT}/health")"
    ;;

  deploy-openviking)
    echo "=== 开始非 Docker 部署 / 校验 OpenViking (端口 ${OPENVIKING_PORT}) ==="
    if [[ "$(check_port_http "http://127.0.0.1:${OPENVIKING_PORT}/health")" == "true" ]]; then
      echo "[openviking] 本机服务已在 http://127.0.0.1:${OPENVIKING_PORT} 运行。"
      exit 0
    fi
    if ! has_cmd uv; then
      echo "[openviking] 未检测到 uv，正在安装 uv..."
      curl -LsSf https://astral.sh/uv/install.sh | sh
      export PATH="${HOME}/.local/bin:${PATH}"
    fi
    uv tool install openviking || uv tool upgrade openviking
    mkdir -p "${HOME}/.openviking"
    if [[ ! -f "${HOME}/.openviking/ov.conf" ]]; then
      local_key="$(openssl rand -hex 24)"
      cat > "${HOME}/.openviking/ov.conf" <<EOF
{
  "server": {
    "host": "127.0.0.1",
    "port": ${OPENVIKING_PORT},
    "root_api_key": "${local_key}"
  }
}
EOF
      chmod 600 "${HOME}/.openviking/ov.conf"
    fi
    if has_cmd pm2; then
      pm2 delete openviking-server >/dev/null 2>&1 || true
      pm2 start "${HOME}/.local/bin/openviking-server" --name openviking-server
      pm2 save >/dev/null 2>&1 || true
    else
      nohup "${HOME}/.local/bin/openviking-server" > "${ROOT_DIR}/logs/openviking.log" 2>&1 &
    fi
    echo "[openviking] 部署完成，健康检查端口 ${OPENVIKING_PORT}。"
    ;;

  deploy-weknora-lite)
    echo "=== 开始非 Docker 部署 WeKnora Lite + Docreader（零容器 / 免 root，端口 ${WEKNORA_PORT}） ==="
    ensure_go
    clone_or_update_weknora
    setup_docreader
    cd "${WEKNORA_DIR}"
    echo "[weknora] 构建前端与 WeKnora-lite 原生二进制..."
    (cd frontend && (npm ci --allow-remote=all --prefer-offline || npm install --allow-remote=all) && npm run build)
    rm -rf web && cp -r frontend/dist web
    SKIP_FRONTEND=1 make build-lite
    mkdir -p "${WEKNORA_DIR}/data/files"
    if [[ ! -f "${WEKNORA_DIR}/.env.lite" ]]; then
      aes_key="$(openssl rand -hex 16)"
      jwt_sec="$(openssl rand -hex 32)"
      cat > "${WEKNORA_DIR}/.env.lite" <<EOF
GIN_MODE=release
LOG_LEVEL=info
HOST=127.0.0.1
PORT=${WEKNORA_PORT}
APP_PORT=${WEKNORA_PORT}
DB_DRIVER=sqlite
DB_PATH=${WEKNORA_DIR}/data/weknora.db
RETRIEVE_DRIVER=sqlite
STORAGE_TYPE=local
LOCAL_STORAGE_BASE_DIR=${WEKNORA_DIR}/data/files
STREAM_MANAGER_TYPE=memory
DOCREADER_ADDR=127.0.0.1:${WEKNORA_DOCREADER_PORT}
DOCREADER_TRANSPORT=grpc
OLLAMA_BASE_URL=http://127.0.0.1:11434
SYSTEM_AES_KEY=${aes_key}
JWT_SECRET=${jwt_sec}
NEO4J_ENABLE=false
WEKNORA_SANDBOX_MODE=disabled
ENABLE_GRAPH_RAG=false
EOF
    fi
    if has_cmd pm2; then
      pm2 delete weknora-docreader weknora-server >/dev/null 2>&1 || true
      if [[ -d "${WEKNORA_DIR}/docreader" ]]; then
        PYTHONPATH="${WEKNORA_DIR}" DOCREADER_GRPC_PORT="${WEKNORA_DOCREADER_PORT}" pm2 start "${WEKNORA_DIR}/docreader/.venv/bin/python" --name weknora-docreader --cwd "${WEKNORA_DIR}" -- -m docreader.main
      fi
      pm2 start "${WEKNORA_DIR}/WeKnora-lite" --name weknora-server --cwd "${WEKNORA_DIR}"
      pm2 save >/dev/null 2>&1 || true
    fi
    echo "[weknora] 非 Docker Lite 版部署完毕: http://127.0.0.1:${WEKNORA_PORT}"
    ;;

  deploy-weknora-standard)
    echo "=== 开始非 Docker 部署 WeKnora 标准版（PostgreSQL + Qdrant/pg_search + Redis，端口 ${WEKNORA_PORT}） ==="
    if [[ -z "${DATABASE_URL:-}" && -f "${ROOT_DIR}/apps/api/.env" ]]; then
      DATABASE_URL="$(grep -E '^DATABASE_URL=' "${ROOT_DIR}/apps/api/.env" | head -n1 | cut -d= -f2- || true)"
    fi
    if [[ -z "${DATABASE_URL:-}" ]]; then
      echo "[weknora] ERROR: 未找到 DATABASE_URL，请先配置宿主机 PostgreSQL 连接串。" >&2
      exit 2
    fi

    preload_libs="$(psql "${DATABASE_URL}" -tAc "SHOW shared_preload_libraries" 2>/dev/null || echo "")"
    has_pg_search="$(psql "${DATABASE_URL}" -tAc "SELECT 1 FROM pg_available_extensions WHERE name='pg_search'" 2>/dev/null || echo "")"
    retrieve_driver="qdrant"
    if [[ "${has_pg_search}" == "1" && ",${preload_libs// /}," == *",pg_search,"* ]]; then
      retrieve_driver="postgres"
    fi
    echo "[weknora] 标准版检索引擎选定为: ${retrieve_driver}"

    if [[ "${retrieve_driver}" == "qdrant" ]]; then
      qdrant_dir="${SERVICES_DIR}/qdrant"
      mkdir -p "${qdrant_dir}/storage"
      if [[ ! -x "${qdrant_dir}/qdrant" ]]; then
        echo "[qdrant] 正在下载静态 Qdrant 二进制（免 Docker / 免 root）..."
        q_arch="x86_64-unknown-linux-gnu"
        [[ "$(uname -m)" == "aarch64" ]] && q_arch="aarch64-unknown-linux-gnu"
        curl -fSL "https://github.com/qdrant/qdrant/releases/download/v1.20.2/qdrant-${q_arch}.tar.gz" -o /tmp/qdrant.tgz
        tar -C "${qdrant_dir}" -xzf /tmp/qdrant.tgz
        rm -f /tmp/qdrant.tgz
      fi
      cat > "${qdrant_dir}/config.yaml" <<EOF
storage:
  storage_path: ${qdrant_dir}/storage
service:
  host: 127.0.0.1
  http_port: 6333
  grpc_port: 6334
telemetry_disabled: true
EOF
      cat > "${qdrant_dir}/start-qdrant.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
unset LD_LIBRARY_PATH
cd "${qdrant_dir}"
exec "${qdrant_dir}/qdrant" --config-path "${qdrant_dir}/config.yaml"
EOF
      chmod +x "${qdrant_dir}/start-qdrant.sh"
      if has_cmd pm2; then
        pm2 delete weknora-qdrant >/dev/null 2>&1 || true
        pm2 start "${qdrant_dir}/start-qdrant.sh" --name weknora-qdrant --cwd "${qdrant_dir}"
      fi
    fi

    ensure_go
    clone_or_update_weknora
    setup_docreader
    cd "${WEKNORA_DIR}"
    if [[ ! -f "${WEKNORA_DIR}/web/index.html" ]]; then
      echo "[weknora] 构建标准版前端产物..."
      (cd frontend && (npm ci --allow-remote=all --prefer-offline || npm install --allow-remote=all) && npm run build)
      rm -rf web && cp -r frontend/dist web
    fi
    if [[ ! -x "${WEKNORA_DIR}/WeKnora" ]]; then
      echo "[weknora] 编译标准版 Go 二进制..."
      make build-prod
    fi
    mkdir -p "${WEKNORA_DIR}/data/files"
    python3 - "${DATABASE_URL}" "${WEKNORA_DIR}" "${WEKNORA_PORT}" "${WEKNORA_DOCREADER_PORT}" "${retrieve_driver}" <<'PY'
import sys, urllib.parse, subprocess, secrets
from pathlib import Path

db_url, weknora_dir, app_port, doc_port, retrieve_driver = sys.argv[1:6]
u = urllib.parse.urlparse(db_url)
db_host = u.hostname or '127.0.0.1'
db_port = str(u.port or 5432)
db_user = urllib.parse.unquote(u.username or 'leyova')
db_pass = urllib.parse.unquote(u.password or '')
admin_url = urllib.parse.urlunparse(u._replace(path='/postgres'))
weknora_url = urllib.parse.urlunparse(u._replace(path='/weknora'))

exists = subprocess.run(
    ['psql', admin_url, '-tAc', "SELECT 1 FROM pg_database WHERE datname='weknora'"],
    capture_output=True, text=True, check=True
).stdout.strip()

env_path = Path(weknora_dir) / '.env'
aes_key = secrets.token_hex(16)
jwt_sec = secrets.token_hex(32)
wk_db_pass = secrets.token_hex(16)
if env_path.exists():
    for line in env_path.read_text(encoding='utf-8').splitlines():
        if line.startswith('SYSTEM_AES_KEY='):
            aes_key = line.split('=', 1)[1].strip() or aes_key
        elif line.startswith('JWT_SECRET='):
            jwt_sec = line.split('=', 1)[1].strip() or jwt_sec
        elif line.startswith('DB_PASSWORD=') and line.split('=', 1)[1].strip():
            wk_db_pass = line.split('=', 1)[1].strip()

# 创建独立 PostgreSQL 角色 weknora（确保 DB_PASSWORD 非空，避免 GORM key-value DSN 解析错库）
role_exists = subprocess.run(
    ['psql', admin_url, '-tAc', "SELECT 1 FROM pg_roles WHERE rolname='weknora'"],
    capture_output=True, text=True, check=True
).stdout.strip()
safe_pass = wk_db_pass.replace("'", "''")
if role_exists != '1':
    subprocess.run(['psql', admin_url, '-v', 'ON_ERROR_STOP=1', '-c', f"CREATE ROLE weknora WITH LOGIN PASSWORD '{safe_pass}'"], check=True)
else:
    subprocess.run(['psql', admin_url, '-v', 'ON_ERROR_STOP=1', '-c', f"ALTER ROLE weknora WITH PASSWORD '{safe_pass}'"], check=True)

if exists != '1':
    subprocess.run(['psql', admin_url, '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE DATABASE weknora OWNER weknora'], check=True)
else:
    owner = subprocess.run(
        ['psql', admin_url, '-tAc', "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='weknora'"],
        capture_output=True, text=True, check=True
    ).stdout.strip()
    if owner != 'weknora':
        subprocess.run(['psql', admin_url, '-v', 'ON_ERROR_STOP=1', '-c', 'DROP DATABASE weknora'], check=True)
        subprocess.run(['psql', admin_url, '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE DATABASE weknora OWNER weknora'], check=True)

ext_sql = 'ALTER SCHEMA public OWNER TO weknora; CREATE EXTENSION IF NOT EXISTS "uuid-ossp"; CREATE EXTENSION IF NOT EXISTS pg_trgm;'
if retrieve_driver == 'postgres':
    ext_sql += ' CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pg_search CASCADE;'
subprocess.run(['psql', weknora_url, '-v', 'ON_ERROR_STOP=1', '-c', ext_sql], check=True)

qdrant_block = ""
if retrieve_driver == 'qdrant':
    qdrant_block = """QDRANT_HOST=127.0.0.1
QDRANT_PORT=6334
QDRANT_REST_PORT=6333
QDRANT_COLLECTION=weknora_embeddings
QDRANT_USE_TLS=false
"""

env_path.write_text(f"""AUTO_MIGRATE=true
GIN_MODE=release
LOG_LEVEL=info
HOST=127.0.0.1
PORT={app_port}
APP_PORT={app_port}
SERVER_HOST=127.0.0.1
SERVER_PORT={app_port}
WEKNORA_WEB_DIR={weknora_dir}/web
DB_DRIVER=postgres
DB_HOST={db_host}
DB_PORT={db_port}
DB_USER=weknora
DB_PASSWORD={wk_db_pass}
DB_NAME=weknora
RETRIEVE_DRIVER={retrieve_driver}
{qdrant_block}STREAM_MANAGER_TYPE=redis
REDIS_ADDR=127.0.0.1:6379
REDIS_PASSWORD=
REDIS_DB=1
REDIS_PREFIX=weknora:stream:
STORAGE_TYPE=local
LOCAL_STORAGE_BASE_DIR={weknora_dir}/data/files
DOCREADER_ADDR=127.0.0.1:{doc_port}
DOCREADER_TRANSPORT=grpc
OLLAMA_OPTIONAL=true
OLLAMA_BASE_URL=http://127.0.0.1:11434
WEKNORA_SANDBOX_MODE=disabled
NEO4J_ENABLE=false
ENABLE_GRAPH_RAG=false
DISABLE_REGISTRATION=false
SYSTEM_AES_KEY={aes_key}
JWT_SECRET={jwt_sec}
""", encoding='utf-8')
env_path.chmod(0o600)
print(f"[weknora] PostgreSQL 库 weknora (role=weknora) 与标准版 .env ({retrieve_driver}) 初始化完成")
PY
    cat > "${WEKNORA_DIR}/start-weknora.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
unset LD_LIBRARY_PATH
unset DB_HOST DB_PORT DB_USER DB_PASSWORD DB_NAME
export ENV_FILE="${WEKNORA_DIR}/.env"
cd "${WEKNORA_DIR}"
exec "${WEKNORA_DIR}/WeKnora"
EOF
    chmod +x "${WEKNORA_DIR}/start-weknora.sh"
    if has_cmd pm2; then
      pm2 delete weknora-docreader weknora-server >/dev/null 2>&1 || true
      PYTHONPATH="${WEKNORA_DIR}" DOCREADER_GRPC_PORT="${WEKNORA_DOCREADER_PORT}" pm2 start "${WEKNORA_DIR}/docreader/.venv/bin/python" --name weknora-docreader --cwd "${WEKNORA_DIR}" -- -m docreader.main
      pm2 start "${WEKNORA_DIR}/start-weknora.sh" --name weknora-server --cwd "${WEKNORA_DIR}"
      pm2 save >/dev/null 2>&1 || true
    fi
    echo "[weknora] 非 Docker 标准版部署完毕: http://127.0.0.1:${WEKNORA_PORT}"
    ;;

  *)
    echo "未知操作: ${CMD}" >&2
    exit 1
    ;;
esac
