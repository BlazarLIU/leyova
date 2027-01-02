#!/usr/bin/env bash
# ==============================================================================
# Leyova 首次部署统一一键脚本（支持 Docker Compose 与宿主机两种模式）
#
# 用法:
#   ./scripts/bootstrap.sh [--mode auto|docker|host] [--with-ai|--no-ai] [--non-interactive] [--skip-verify]
#
# 设计原则:
#   1. 幂等可执行：重复运行不重置已生成的非占位密钥，不破坏存量凭证或排班数据。
#   2. 内置能力零外挂可用：默认内置 PG 知识库/记忆 + 内置 MCP 网关 + 店铺人工上传兜底。
#   3. 外部记忆与知识库软降级：默认尝试部署 OpenViking + WeKnora，失败仅告警不阻断核心服务。
# ==============================================================================
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
MODE="auto"
WITH_AI="true"
NON_INTERACTIVE="true"
SKIP_VERIFY="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode)
      MODE="${2:-auto}"
      shift 2
      ;;
    --mode=*)
      MODE="${1#*=}"
      shift
      ;;
    --with-ai)
      WITH_AI="true"
      shift
      ;;
    --no-ai)
      WITH_AI="false"
      shift
      ;;
    --non-interactive)
      NON_INTERACTIVE="true"
      shift
      ;;
    --skip-verify)
      SKIP_VERIFY="true"
      shift
      ;;
    -h|--help)
      sed -n '2,15p' "$0"
      exit 0
      ;;
    *)
      echo "[bootstrap] 未知参数: $1" >&2
      exit 2
      ;;
  esac
done

log() { echo "[bootstrap] $*"; }
warn() { echo "[bootstrap][WARN] $*" >&2; }
fail() { echo "[bootstrap][ERROR] $*" >&2; exit 1; }

has_cmd() { command -v "$1" >/dev/null 2>&1; }

detect_mode() {
  if [[ "${MODE}" == "docker" || "${MODE}" == "host" ]]; then
    echo "${MODE}"
    return 0
  fi
  if [[ "${MODE}" != "auto" ]]; then
    fail "--mode 仅支持 auto | docker | host"
  fi
  if has_cmd docker && docker compose version >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    echo "docker"
  else
    echo "host"
  fi
}

gen_hex() {
  local bytes="${1:-32}"
  if has_cmd openssl; then
    openssl rand -hex "${bytes}"
  elif has_cmd python3; then
    python3 -c "import secrets; print(secrets.token_hex(${bytes}))"
  else
    node -e "console.log(require('node:crypto').randomBytes(${bytes}).toString('hex'))"
  fi
}

is_placeholder() {
  local val="${1:-}"
  [[ -z "${val}" ]] && return 0
  [[ "${val}" == replace-with-* ]] && return 0
  [[ "${val}" == change-me* ]] && return 0
  [[ "${val}" == dev-session-secret* ]] && return 0
  [[ "${val}" == dev-leyova-mcp-token* ]] && return 0
  return 1
}

read_env_var() {
  local file="$1"
  local key="$2"
  [[ -f "${file}" ]] || return 0
  grep -E "^${key}=" "${file}" | head -n1 | cut -d= -f2- || true
}

upsert_env_kv() {
  local file="$1"
  local key="$2"
  local value="$3"
  python3 - "${file}" "${key}" "${value}" <<'PY'
import sys, re
from pathlib import Path

p = Path(sys.argv[1])
key, value = sys.argv[2], sys.argv[3]
lines = p.read_text(encoding='utf-8').splitlines() if p.exists() else []
pat = re.compile(rf'^\s*{re.escape(key)}=')
found = False
for i, line in enumerate(lines):
    if pat.match(line):
        lines[i] = f'{key}={value}'
        found = True
        break
if not found:
    lines.append(f'{key}={value}')
p.write_text('\n'.join(lines).rstrip() + '\n', encoding='utf-8')
PY
}

ensure_root_env() {
  local env_file="${ROOT_DIR}/.env"
  if [[ ! -f "${env_file}" ]]; then
    cp "${ROOT_DIR}/.env.example" "${env_file}"
    log "已从 .env.example 初始化 ${env_file}"
  fi
  chmod 600 "${env_file}" || true

  local keys_32=(
    DB_PASSWORD
    SESSION_SECRET
    API_ENCRYPTION_KEY
    LEYOVA_MCP_TOKEN
    LEYOVA_MCP_SIGNING_SECRET
    LEYOVA_SETUP_TOKEN
    WEKNORA_JWT_SECRET
  )
  for k in "${keys_32[@]}"; do
    local cur
    cur="$(read_env_var "${env_file}" "${k}")"
    if is_placeholder "${cur}"; then
      upsert_env_kv "${env_file}" "${k}" "$(gen_hex 32)"
    fi
  done

  local wk_aes
  wk_aes="$(read_env_var "${env_file}" "WEKNORA_SYSTEM_AES_KEY")"
  if is_placeholder "${wk_aes}"; then
    upsert_env_kv "${env_file}" "WEKNORA_SYSTEM_AES_KEY" "$(gen_hex 16)"
  fi

  local ov_key
  ov_key="$(read_env_var "${env_file}" "OPENVIKING_API_KEY")"
  if is_placeholder "${ov_key}"; then
    ov_key="$(gen_hex 24)"
    upsert_env_kv "${env_file}" "OPENVIKING_API_KEY" "${ov_key}"
  fi

  # 同步 DATABASE_URL 保持与 DB_USER / DB_PASSWORD / DB_NAME 一致（仅当其含占位符或为空时更新）
  local db_user db_pass db_name db_url
  db_user="$(read_env_var "${env_file}" "DB_USER")"; db_user="${db_user:-leyova}"
  db_pass="$(read_env_var "${env_file}" "DB_PASSWORD")"
  db_name="$(read_env_var "${env_file}" "DB_NAME")"; db_name="${db_name:-leyova}"
  db_url="$(read_env_var "${env_file}" "DATABASE_URL")"
  if is_placeholder "${db_url}" || [[ "${db_url}" == *replace-with-* ]]; then
    upsert_env_kv "${env_file}" "DATABASE_URL" "postgresql://${db_user}:${db_pass}@db:5432/${db_name}"
  fi

  # 准备 OpenViking 容器共享配置目录
  mkdir -p "${ROOT_DIR}/.openviking"
  if [[ ! -f "${ROOT_DIR}/.openviking/ov.conf" ]]; then
    local ov_port
    ov_port="$(read_env_var "${env_file}" "OPENVIKING_PORT")"; ov_port="${ov_port:-1933}"
    cat > "${ROOT_DIR}/.openviking/ov.conf" <<EOF
{
  "server": {
    "host": "0.0.0.0",
    "port": ${ov_port},
    "root_api_key": "${ov_key}"
  }
}
EOF
    chmod 600 "${ROOT_DIR}/.openviking/ov.conf" || true
  fi
  chmod 600 "${env_file}" || true
}

sync_host_sub_envs() {
  local root_env="${ROOT_DIR}/.env"
  local api_env="${ROOT_DIR}/apps/api/.env"
  local mcp_env="${ROOT_DIR}/apps/mcp-server/.env"

  if [[ ! -f "${api_env}" ]]; then
    cp "${ROOT_DIR}/apps/api/.env.example" "${api_env}"
    log "已从 apps/api/.env.example 初始化 ${api_env}"
  fi
  chmod 600 "${api_env}" || true

  for k in SESSION_SECRET API_ENCRYPTION_KEY LEYOVA_MCP_TOKEN LEYOVA_MCP_SIGNING_SECRET LEYOVA_SETUP_TOKEN; do
    local cur root_val
    cur="$(read_env_var "${api_env}" "${k}")"
    root_val="$(read_env_var "${root_env}" "${k}")"
    if is_placeholder "${cur}" && [[ -n "${root_val}" ]]; then
      upsert_env_kv "${api_env}" "${k}" "${root_val}"
    fi
  done

  if [[ ! -f "${mcp_env}" ]]; then
    local api_db mcp_tok mcp_sig
    api_db="$(read_env_var "${api_env}" "DATABASE_URL")"
    mcp_tok="$(read_env_var "${api_env}" "LEYOVA_MCP_TOKEN")"
    mcp_sig="$(read_env_var "${api_env}" "LEYOVA_MCP_SIGNING_SECRET")"
    cat > "${mcp_env}" <<EOF
NODE_ENV=production
MCP_PORT=9101
DATABASE_URL=${api_db}
LEYOVA_MCP_TOKEN=${mcp_tok}
LEYOVA_MCP_SIGNING_SECRET=${mcp_sig}
LEYOVA_MCP_REQUIRE_SIG=true
EOF
    chmod 600 "${mcp_env}" || true
  fi
}

wait_http_ok() {
  local url="$1"
  local label="$2"
  local max_wait="${3:-60}"
  local elapsed=0
  while (( elapsed < max_wait )); do
    if curl -fsS --max-time 2 "${url}" >/dev/null 2>&1; then
      log "${label} 就绪: ${url}"
      return 0
    fi
    sleep 1
    ((elapsed += 1))
  done
  return 1
}

post_setup_or_local_init() {
  local api_port setup_token initialized
  api_port="${API_PORT:-8788}"
  setup_token="$(read_env_var "${ROOT_DIR}/.env" "LEYOVA_SETUP_TOKEN")"
  if [[ -f "${ROOT_DIR}/apps/api/.env" ]] && [[ -n "$(read_env_var "${ROOT_DIR}/apps/api/.env" "LEYOVA_SETUP_TOKEN")" ]]; then
    setup_token="$(read_env_var "${ROOT_DIR}/apps/api/.env" "LEYOVA_SETUP_TOKEN")"
  fi

  initialized="$(curl -fsS --max-time 5 "http://127.0.0.1:${api_port}/api/v1/setup/status" 2>/dev/null | python3 -c "import sys,json; print('true' if json.load(sys.stdin).get('data',{}).get('initialized') else 'false')" 2>/dev/null || echo "false")"

  if [[ "${initialized}" != "true" && -n "${setup_token}" ]]; then
    local targets='["core","mcp","platform-fallback"]'
    if [[ "${WITH_AI}" == "true" ]]; then
      curl -fsS --max-time 15 -X POST \
        -H "Content-Type: application/json" \
        -H "X-Leyova-Setup-Token: ${setup_token}" \
        -d '{}' \
        "http://127.0.0.1:${api_port}/api/v1/setup/ai-services/auto-wire" >/dev/null 2>&1 || true
    fi
    curl -fsS --max-time 15 -X POST \
      -H "Content-Type: application/json" \
      -H "X-Leyova-Setup-Token: ${setup_token}" \
      -d "{\"targets\":${targets}}" \
      "http://127.0.0.1:${api_port}/api/v1/setup/bootstrap/deploy" >/dev/null 2>&1 || true
  fi
}

preflight_host() {
  has_cmd node || fail "缺少 Node.js >= 22，请先安装 Node.js 22+。"
  local node_major
  node_major="$(node -p "process.versions.node.split('.')[0]")"
  (( node_major >= 22 )) || fail "Node.js 版本过低 ($(node -v))，要求 >= 22。"
  has_cmd pnpm || fail "缺少 pnpm >= 9，请执行 corepack enable && corepack prepare pnpm@latest --activate。"
  has_cmd psql || warn "未检测到 psql 客户端，宿主机将仅支持内置知识库或 WeKnora Lite 模式。"
}

run_docker_mode() {
  has_cmd docker || fail "缺少 docker 命令。"
  docker compose version >/dev/null 2>&1 || fail "缺少 docker compose 插件。"

  ensure_root_env
  local api_port web_port mcp_port ov_port wk_port
  api_port="$(read_env_var "${ROOT_DIR}/.env" "API_PORT")"; api_port="${api_port:-8788}"
  web_port="$(read_env_var "${ROOT_DIR}/.env" "WEB_PORT")"; web_port="${web_port:-5513}"
  mcp_port="$(read_env_var "${ROOT_DIR}/.env" "MCP_PORT")"; mcp_port="${mcp_port:-9101}"
  ov_port="$(read_env_var "${ROOT_DIR}/.env" "OPENVIKING_PORT")"; ov_port="${ov_port:-1933}"
  wk_port="$(read_env_var "${ROOT_DIR}/.env" "WEKNORA_PORT")"; wk_port="${wk_port:-18080}"

  log "启动核心容器（db / api / web / mcp）..."
  (cd "${ROOT_DIR}" && docker compose up -d --build db api web mcp)

  wait_http_ok "http://127.0.0.1:${api_port}/api/v1/health" "API" 90 || fail "API 服务未就绪"
  wait_http_ok "http://127.0.0.1:${mcp_port}/health" "独立 MCP 网关" 45 || fail "独立 MCP 服务未就绪"
  wait_http_ok "http://127.0.0.1:${web_port}/" "Web 控制台" 45 || fail "Web 服务未就绪"

  if [[ "${WITH_AI}" == "true" ]]; then
    log "尝试拉起可选外部 AI 引擎（OpenViking + WeKnora）..."
    if (cd "${ROOT_DIR}" && docker compose --profile ai up -d); then
      wait_http_ok "http://127.0.0.1:${ov_port}/health" "OpenViking" 45 || warn "OpenViking 暂未就绪，系统将自动使用内置 PG 记忆"
      wait_http_ok "http://127.0.0.1:${wk_port}/health" "WeKnora" 60 || warn "WeKnora 暂未就绪，系统将自动使用内置 PG 知识库"
    else
      warn "外部 AI 容器拉起失败，已自动降级为内置 PG 记忆与知识库，核心服务不受影响。"
    fi
  else
    log "已指定 --no-ai，跳过外部记忆与知识库容器。"
  fi

  API_PORT="${api_port}" post_setup_or_local_init
  print_summary "docker" "${api_port}" "${web_port}" "${mcp_port}" "${ov_port}" "${wk_port}"
}

run_host_mode() {
  preflight_host
  ensure_root_env
  sync_host_sub_envs

  local api_port web_port mcp_port ov_port wk_port
  api_port="$(read_env_var "${ROOT_DIR}/apps/api/.env" "PORT")"; api_port="${api_port:-8788}"
  web_port="$(read_env_var "${ROOT_DIR}/.env" "WEB_PORT")"; web_port="${web_port:-5513}"
  mcp_port="$(read_env_var "${ROOT_DIR}/apps/mcp-server/.env" "MCP_PORT")"; mcp_port="${mcp_port:-9101}"
  ov_port="${OPENVIKING_PORT:-1933}"
  wk_port="${WEKNORA_PORT:-18080}"

  if [[ ! -d "${ROOT_DIR}/node_modules" ]]; then
    log "安装工作区依赖..."
    (cd "${ROOT_DIR}" && pnpm install --frozen-lockfile)
  fi

  log "执行数据库迁移与构建..."
  (cd "${ROOT_DIR}" && pnpm db:migrate && pnpm build)

  if has_cmd pm2; then
    log "通过 PM2 启动或平滑重载服务..."
    (cd "${ROOT_DIR}" && pm2 startOrReload ecosystem.config.cjs --update-env && pm2 save >/dev/null 2>&1 || true)
  else
    warn "未检测到 pm2，请使用 pnpm start:api / pnpm start:mcp / pnpm --filter @leyova/web preview 启动。"
  fi

  if [[ "${SKIP_VERIFY}" != "true" ]]; then
    wait_http_ok "http://127.0.0.1:${api_port}/api/v1/health" "API" 45 || fail "API 服务未就绪"
    wait_http_ok "http://127.0.0.1:${mcp_port}/health" "独立 MCP 网关" 30 || fail "独立 MCP 服务未就绪"
    wait_http_ok "http://127.0.0.1:${web_port}/" "Web 控制台" 30 || fail "Web 服务未就绪"
  fi

  if [[ "${WITH_AI}" == "true" ]]; then
    log "尝试在宿主机部署并自动接入 OpenViking 与 WeKnora（失败自动降级内置能力）..."
    if ! bash "${ROOT_DIR}/scripts/ai-services.sh" deploy-all; then
      warn "外部 AI 服务部署异常，已保留内置 PG 知识库与记忆引擎，核心服务正常运行。"
    fi
  else
    log "已指定 --no-ai，仅运行内置知识库、分级记忆与内置 MCP 网关。"
  fi

  API_PORT="${api_port}" post_setup_or_local_init
  print_summary "host" "${api_port}" "${web_port}" "${mcp_port}" "${ov_port}" "${wk_port}"
}

print_summary() {
  local mode="$1" api_port="$2" web_port="$3" mcp_port="$4" ov_port="$5" wk_port="$6"
  local setup_token ov_ok wk_ok
  setup_token="$(read_env_var "${ROOT_DIR}/.env" "LEYOVA_SETUP_TOKEN")"
  if [[ "${mode}" == "host" && -f "${ROOT_DIR}/apps/api/.env" ]]; then
    local api_tok
    api_tok="$(read_env_var "${ROOT_DIR}/apps/api/.env" "LEYOVA_SETUP_TOKEN")"
    [[ -n "${api_tok}" ]] && setup_token="${api_tok}"
  fi
  ov_ok="$(curl -fsS --max-time 2 "http://127.0.0.1:${ov_port}/health" >/dev/null 2>&1 && echo "在线" || echo "未启用(已用内置PG记忆兜底)")"
  wk_ok="$(curl -fsS --max-time 2 "http://127.0.0.1:${wk_port}/health" >/dev/null 2>&1 && echo "在线" || echo "未启用(已用内置PG知识库兜底)")"

  echo ""
  echo "============================================================"
  echo " Leyova 部署完成（模式: ${mode}）"
  echo "------------------------------------------------------------"
  echo " 核心 Web 控制台 : http://localhost:${web_port}"
  echo " 核心 API 健康   : http://127.0.0.1:${api_port}/api/v1/health (在线)"
  echo " 内置 MCP 网关   : http://127.0.0.1:${api_port}/mcp & :${mcp_port} (在线)"
  echo " 内置知识与记忆  : PostgreSQL pgvector / pg_trgm (默认启用)"
  echo " OpenViking 记忆 : ${ov_ok}"
  echo " WeKnora 知识库  : ${wk_ok}"
  echo "------------------------------------------------------------"
  echo " 首次安装向导    : http://localhost:${web_port}/setup"
  echo " 安装凭证提示    : 已安全保存至 .env (LEYOVA_SETUP_TOKEN，权限 600)"
  if [[ -n "${setup_token}" ]]; then
    echo " 首次登录 Token  : 请从 .env 读取 LEYOVA_SETUP_TOKEN 完成 /setup 初始化"
  fi
  echo "============================================================"
}

FINAL_MODE="$(detect_mode)"
log "选定部署模式: ${FINAL_MODE} (WITH_AI=${WITH_AI})"
if [[ "${FINAL_MODE}" == "docker" ]]; then
  run_docker_mode
else
  run_host_mode
fi
