#!/usr/bin/env bash
set -euo pipefail
umask 077
ROOT="$1"
ID="$2"
MODE="${3:-standard}"
[[ "$ROOT" == /* && "$ROOT" != / && "$ID" =~ ^[0-9]+-[0-9]+$ ]] || { echo "Invalid release target" >&2; exit 1; }
ROOT="$(cd "$ROOT" && pwd -P)"
LEGACY="$ROOT/geo-strategy-system"
STAGE="$ROOT/.geo-releases/$ID"
[[ -d "$STAGE" && ! -L "$STAGE" && ! -L "$ROOT/.geo-releases" && -f "$STAGE/package-lock.json" ]] ||
  { echo "Missing isolated release input" >&2; exit 1; }
LOCK="$ROOT/.geo-ship.lock"
mkdir "$LOCK" || { echo "Another deploy or interrupted activation is pending" >&2; exit 1; }
trap 'rmdir "$LOCK"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

ACTIVE="$(node "$STAGE/deploy/ecs/activate-release.cjs" active "$ROOT")"
[[ "$STAGE" != "$ACTIVE" ]] || { echo "Will not rebuild the current release" >&2; exit 1; }
cd "$LEGACY"
if [[ "$MODE" == prepare ]]; then
  # A host build/probe never loads any of the live layers. Report only which
  # fixed basenames are present; an actual switch still enforces a single config.
  for scope in legacy root parent active; do
    case "$scope" in
      legacy) env_dir="$LEGACY" ;;
      root) env_dir="$ROOT" ;;
      parent) env_dir="$ROOT/.." ;;
      active) env_dir="$ACTIVE" ;;
    esac
    for name in .env .env.local .env.production .env.production.local; do
      if [[ -f "$env_dir/$name" ]]; then printf 'Host dotenv present (not loaded): %s/%s\n' "$scope" "$name"; fi
    done
  done
else
  ENV_FILE=""
  for f in "${GEO_ENV_FILE:-}" "$LEGACY/.env.production" "$ROOT/.env.production" "$ROOT/../.env.production"; do
    if [[ -n "$f" && -f "$f" ]]; then ENV_FILE="$(cd "$(dirname "$f")" && pwd -P)/$(basename "$f")"; break; fi
  done
  for f in "$LEGACY/.env" "$LEGACY/.env.local" "$LEGACY/.env.production.local" "$ACTIVE/.env" "$ACTIVE/.env.local" "$ACTIVE/.env.production.local" "$STAGE/.env" "$STAGE/.env.local" "$STAGE/.env.production.local" "$STAGE/.env.production"; do
    if [[ -f "$f" && ( -z "$ENV_FILE" || ! "$f" -ef "$ENV_FILE" ) ]]; then
      echo "Multiple runtime dotenv files are not safe to carry through a switch. Select a single authoritative production environment on the host." >&2
      exit 2
    fi
  done
  if [[ -n "$ENV_FILE" ]]; then
    set -a
    # Host-managed trusted file, never synced from CI.
    source "$ENV_FILE"
    set +a
    export GEO_ENV_FILE="$ENV_FILE"
  fi
fi

cd "$STAGE"
WEB_NODE="$(node scripts/official-auth/web-runtime.cjs --path)"
if [[ -n "$WEB_NODE" ]]; then export PATH="$(dirname "$WEB_NODE"):$PATH"; fi
if [[ "$MODE" == callback-bootstrap ]]; then
  node - <<'JS'
const v=process.env, flags=["WECHAT","DOUYIN"].some(p=>v["GEO_OFFICIAL_"+p+"_WRITES"]==="1")
let rules
try{rules=JSON.parse(v.GEO_OFFICIAL_ROLLOUT||"{}")}catch{}
if(flags||!rules||Array.isArray(rules)||typeof rules!=="object"||Object.keys(rules).length){console.error("Callback bootstrap requires official account rollout and writes to remain off.");process.exitCode=2}
JS
elif [[ "$MODE" == official-ga ]]; then
  node - <<'JS'
const v = process.env
let rules
try { rules = JSON.parse(v.GEO_OFFICIAL_ROLLOUT || "{}") } catch {}
const platforms = ["wechat", "douyin"]
const version = require("./desktop/package.json").version
if (!platforms.every(p => v["GEO_OFFICIAL_"+p.toUpperCase()+"_WRITES"] === "1" && rules?.[p]?.mode === "all")
    || v.GEO_DESKTOP_STABLE_VERSION !== version) {
  console.error("Complete release requires both approved channels in all mode and the matching desktop stable version.")
  process.exitCode = 2
}
JS
elif [[ "$MODE" != standard && "$MODE" != prepare ]]; then
  echo "Unsupported release mode" >&2
  exit 2
fi

# Keep closed-source adapter files from the existing app; copy into the private stage only.
for f in platform-service.cjs multimedia-platform-service.cjs login-detectors.cjs; do
  rel="integrations/local-publisher/vendor/$f"
  if [[ -f "$ACTIVE/$rel" ]]; then mkdir -p "$(dirname "$rel")"; cp "$ACTIVE/$rel" "$rel"; fi
done
PUBLIC_ENV=("PATH=$PATH" "HOME=$HOME" "TMPDIR=${TMPDIR:-/tmp}" "NEXT_TELEMETRY_DISABLED=1")
for x in ${!NEXT_PUBLIC_@}; do PUBLIC_ENV+=("$x=${!x}"); done
if [[ -n "${PUBLIC_APP_URL:-}" ]]; then PUBLIC_ENV+=("PUBLIC_APP_URL=$PUBLIC_APP_URL"); fi
env -i "${PUBLIC_ENV[@]}" npm ci --include=dev
if [[ "${GEO_OFFICIAL_WECHAT_WRITES:-0}" == 1 ]]; then "$WEB_NODE" --import tsx scripts/official-auth/wechat-ga-readiness.mts; fi
if [[ "${GEO_OFFICIAL_DOUYIN_WRITES:-0}" == 1 ]]; then "$WEB_NODE" --import tsx scripts/official-auth/douyin-ga-readiness.mts; fi
if [[ "$MODE" == official-ga ]]; then
  "$WEB_NODE" --import tsx -e '
    const {verifiedDesktopVersion}=require("./src/lib/desktop-public-release.ts")
    verifiedDesktopVersion().then(version=>{
      if (version!==process.env.GEO_DESKTOP_STABLE_VERSION) {
        console.error("The matching published desktop release and consent manifests could not be verified.")
        process.exitCode=2
      }
    }).catch(()=>{process.exitCode=2})'
fi

if [[ "$MODE" == prepare && -n "${CI_RELEASE_SHA:-}" ]]; then
  node - <<'JS'
const fs=require("node:fs"),crypto=require("node:crypto");
const m=JSON.parse(fs.readFileSync(".next/geo-ci-prepare.json", "utf8"));
const lockSha=crypto.createHash("sha256").update(fs.readFileSync("package-lock.json")).digest("hex");
if(m.sourceSha!==process.env.CI_RELEASE_SHA || m.lockSha!==lockSha || m.platform!==process.platform || m.arch!==process.arch) {
  console.error("Prepared CI artifact does not match the requested source, lock or host platform.");
  process.exit(2);
}
JS
  echo "Using the exact CI build for isolated ECS preparation; production builds never use this fixture artifact."
else
  env -i "${PUBLIC_ENV[@]}" GEO_LOW_MEMORY_BUILD=1 NODE_OPTIONS=--max-old-space-size=3072 \
    GEO_SKIP_BUILD_TYPECHECK=1 KV_BACKEND=file GEO_LOCAL_PUBLISHING=0 npm run build -- --webpack
fi
env -i "${PUBLIC_ENV[@]}" node deploy/ecs/probe-build.cjs "$STAGE"
echo "Stage ready: no changes have been made to the running release."
if [[ "$MODE" == prepare ]]; then
  echo "Prepare only: PM2, migrations and public traffic are unchanged."
  exit 0
fi

# Only now prepare known additive schema migrations and shared local state.
# Neither source rollback nor service rollback reverts PostgreSQL migrations.
if [[ -n "${DATABASE_URL:-}" ]]; then
  npm run db:migrate:system-outputs
  npm run db:migrate:penetration-automation
  npm run db:migrate:feedback-automation
  npm run db:migrate:publishing-plans
  npm run db:migrate:content-production
fi
mkdir -p "$LEGACY/.data"
DATA="$(cd "$LEGACY/.data" && pwd -P)"
case "$DATA" in "$ROOT"/.geo-releases|"$ROOT"/.geo-releases/*) echo "Runtime data cannot live inside a releasable build" >&2; exit 2;; esac
if [[ -L .data ]]; then echo "Unexpected preflight data symlink" >&2; exit 2; fi
if [[ -e .data ]]; then mv .data ".preflight-data-$ID"; fi
ln -s "$DATA" .data
export GEO_SHARED_APP_DATA_DIR="$DATA" GEO_DEPLOY_RESOLVED_ENV=1
node deploy/ecs/activate-release.cjs activate "$ROOT" "$STAGE"
