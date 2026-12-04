#!/usr/bin/env bash
# Run from any directory. Requires local Docker, cached postgres:16-alpine and redis:7-alpine.
set -euo pipefail

case "${1:-}" in
  ""|--activations|--billing|--content-media|--contract|--site|--cards|--penetration|--domains|--workspace|--media-catalog|--site-builder|--site-team|--image-text) ;;
  *) echo "Usage: $0 [--activations|--billing|--content-media|--contract|--site|--cards|--penetration|--domains|--workspace|--media-catalog|--site-builder|--site-team|--image-text]" >&2; exit 2 ;;
esac
project_dir="$(cd "$(dirname "$0")/.." && pwd)"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/geo-premium-journey.XXXXXXXX")"
run_id="geo-premium-$(basename "$scratch" | tr '[:upper:].' '[:lower:]-')"
pg_container="$run_id-pg"
redis_container="$run_id-redis"
docker_context="$(docker context show)"
if [[ "$(docker context inspect "$docker_context" --format '{{.Endpoints.docker.Host}}')" != unix://* ]]; then
  rmdir "$scratch"
  echo 'A local Docker context with a Unix socket is required.' >&2
  exit 1
fi
docker_local=(docker --context "$docker_context")
cleanup() {
  if [[ "$?" -ne 0 && -n "${evidence_dir:-}" && -f "$scratch/fixture-next.log" ]]; then
    cp "$scratch/fixture-next.log" "$evidence_dir/fixture-next.log"
  fi
  "${docker_local[@]}" rm -f -v "$pg_container" "$redis_container" >/dev/null 2>&1 || true
  rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

fixture_password="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(20).toString("hex"))')"
"${docker_local[@]}" run --detach --rm --pull=never --name "$pg_container" \
  --tmpfs /var/lib/postgresql/data -p 127.0.0.1::5432 \
  -e POSTGRES_DB=geo_premium_journey -e POSTGRES_USER=fixture -e "POSTGRES_PASSWORD=$fixture_password" \
  postgres:16-alpine >/dev/null
"${docker_local[@]}" run --detach --rm --pull=never --name "$redis_container" \
  --tmpfs /data -p 127.0.0.1::6379 redis:7-alpine \
  redis-server --save '' --appendonly no --requirepass "$fixture_password" >/dev/null
pg_port="$("${docker_local[@]}" port "$pg_container" 5432/tcp | cut -d: -f2)"
redis_port="$("${docker_local[@]}" port "$redis_container" 6379/tcp | cut -d: -f2)"

for attempt in {1..60}; do
  if "${docker_local[@]}" exec "$pg_container" pg_isready -h 127.0.0.1 -U fixture -d geo_premium_journey >/dev/null; then
    break
  fi
  sleep 1
done
"${docker_local[@]}" exec "$pg_container" pg_isready -h 127.0.0.1 -U fixture -d geo_premium_journey

# Next auto-loads .env.local from its working directory. Copy only application inputs.
mkdir -p "$scratch/scripts"
cp -R "$project_dir/src" "$scratch/src"
cp -R "$project_dir/public" "$scratch/public"
cp "$project_dir"/{package.json,tsconfig.json,next.config.ts,next-env.d.ts,postcss.config.mjs} "$scratch/"
cp -R "$project_dir/scripts/test-premium-journey" "$scratch/scripts/"
evidence_dir=""
fixture_entry="scripts/test-premium-journey/journey.mts"
if [[ "${1:-}" == --image-text ]]; then
  cp -R "$project_dir/scripts/test-image-text-journey" "$scratch/scripts/"
  mkdir -p "$scratch/scripts/fixtures"
  cp -R "$project_dir/scripts/fixtures/image-text" "$scratch/scripts/fixtures/"
  fixture_entry="scripts/test-image-text-journey/run.mts"
  evidence_dir="$(mktemp -d "${PREMIUM_EVIDENCE_PARENT:-${TMPDIR:-/tmp}}/geo-image-text-evidence.XXXXXXXX")"
  echo "Synthetic image-text acceptance evidence: $evidence_dir"
fi
if [[ "${1:-}" == --activations ]]; then
  fixture_entry="scripts/test-premium-journey/activations.mts"
  evidence_dir="$(mktemp -d "${PREMIUM_EVIDENCE_PARENT:-${TMPDIR:-/tmp}}/geo-premium-activation-evidence.XXXXXXXX")"
  echo "Synthetic activation acceptance evidence: $evidence_dir"
fi
if [[ "${1:-}" == --site-builder || "${1:-}" == --site-team ]]; then
  cp -R "$project_dir/scripts/test-premium-site-builder" "$scratch/scripts/"
  if [[ "${1:-}" == --site-team ]]; then
    cp -R "$project_dir/scripts/test-premium-site-team" "$scratch/scripts/"
  fi
  fixture_entry="scripts/test-premium-site-builder/run.mts"
  evidence_dir="$(mktemp -d "${PREMIUM_EVIDENCE_PARENT:-${TMPDIR:-/tmp}}/geo-site-builder-evidence.XXXXXXXX")"
  echo "Synthetic site builder acceptance evidence: $evidence_dir"
fi
if [[ "${1:-}" == --media-catalog ]]; then
  cp -R "$project_dir/scripts/test-premium-media-catalog" "$scratch/scripts/"
  fixture_entry="scripts/test-premium-media-catalog/run.mts"
  evidence_dir="$(mktemp -d "${PREMIUM_EVIDENCE_PARENT:-${TMPDIR:-/tmp}}/geo-premium-media-catalog-evidence.XXXXXXXX")"
  echo "Synthetic media catalog acceptance evidence: $evidence_dir"
fi
if [[ "${1:-}" == --workspace ]]; then
  cp -R "$project_dir/scripts/test-premium-workspace" "$scratch/scripts/"
  fixture_entry="scripts/test-premium-workspace/run.mts"
  evidence_dir="$(mktemp -d "${PREMIUM_EVIDENCE_PARENT:-${TMPDIR:-/tmp}}/geo-premium-workspace-evidence.XXXXXXXX")"
  echo "Synthetic workspace acceptance evidence: $evidence_dir"
fi
if [[ "${1:-}" == --domains ]]; then
  cp -R "$project_dir/scripts/test-premium-domain" "$scratch/scripts/"
  fixture_entry="scripts/test-premium-domain/run.mts"
  evidence_dir="$(mktemp -d "${PREMIUM_EVIDENCE_PARENT:-${TMPDIR:-/tmp}}/geo-premium-domain-evidence.XXXXXXXX")"
  echo "Synthetic domain acceptance evidence: $evidence_dir"
fi
if [[ "${1:-}" == --penetration ]]; then
  cp -R "$project_dir/scripts/test-premium-penetration" "$scratch/scripts/"
  fixture_entry="scripts/test-premium-penetration/run.mts"
  evidence_dir="$(mktemp -d "${PREMIUM_EVIDENCE_PARENT:-${TMPDIR:-/tmp}}/geo-premium-penetration-evidence.XXXXXXXX")"
  echo "Synthetic penetration acceptance evidence: $evidence_dir"
fi
if [[ "${1:-}" == --cards ]]; then
  cp -R "$project_dir/scripts/test-premium-cards" "$scratch/scripts/"
  fixture_entry="scripts/test-premium-cards/run.mts"
  evidence_dir="$(mktemp -d "${PREMIUM_EVIDENCE_PARENT:-${TMPDIR:-/tmp}}/geo-premium-card-evidence.XXXXXXXX")"
  echo "Synthetic employee acceptance evidence: $evidence_dir"
fi
if [[ "${1:-}" == --billing ]]; then
  cp -R "$project_dir/scripts/test-premium-billing" "$scratch/scripts/"
  evidence_dir="$(mktemp -d "${PREMIUM_EVIDENCE_PARENT:-${TMPDIR:-/tmp}}/geo-premium-billing-evidence.XXXXXXXX")"
  echo "Synthetic billing acceptance evidence: $evidence_dir"
fi
if [[ "${1:-}" == --site ]]; then
  cp -R "$project_dir/scripts/test-premium-site" "$scratch/scripts/"
  fixture_entry="scripts/test-premium-site/run.mts"
  evidence_dir="$(mktemp -d "${PREMIUM_EVIDENCE_PARENT:-${TMPDIR:-/tmp}}/geo-premium-site-evidence.XXXXXXXX")"
  echo "Synthetic site acceptance evidence: $evidence_dir"
fi
if [[ "${1:-}" == --content-media || "${1:-}" == --contract ]]; then
  cp -R "$project_dir/scripts/test-premium-contract" "$scratch/scripts/"
  cp -R "$project_dir/scripts/test-premium-journey2" "$scratch/scripts/"
  evidence_dir="$(mktemp -d "${PREMIUM_EVIDENCE_PARENT:-${TMPDIR:-/tmp}}/geo-premium-evidence.XXXXXXXX")"
  echo "Synthetic acceptance evidence: $evidence_dir"
fi
cp "$project_dir/scripts/reconcile-premium-public.mts" "$scratch/scripts/"
ln -s "$project_dir/node_modules" "$scratch/node_modules"
cd "$scratch"
env -i PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" \
  DATABASE_URL="postgresql://fixture:$fixture_password@127.0.0.1:$pg_port/geo_premium_journey" \
  KV_BACKEND=redis REDIS_URL="redis://:$fixture_password@127.0.0.1:$redis_port" \
  AUTH_SECRET="$fixture_password" ADMIN_EMAILS=operator@fixture.invalid \
  LOCAL_PUBLISHER_SOCKET="$scratch/absent.sock" NEXT_TELEMETRY_DISABLED=1 \
  PREMIUM_FIXTURE_EVIDENCE="$evidence_dir" \
  PREMIUM_TEST_ASR_PYTHON="${PREMIUM_TEST_ASR_PYTHON:-}" PREMIUM_TEST_ASR_MODEL="${PREMIUM_TEST_ASR_MODEL:-}" \
  PREMIUM_TEST_MAC_DMG="${PREMIUM_TEST_MAC_DMG:-}" \
  PLAYWRIGHT_CHROMIUM_EXECUTABLE="${PLAYWRIGHT_CHROMIUM_EXECUTABLE:-}" \
  DASHSCOPE_API_KEY=fixture-only \
  node --conditions=react-server --import tsx "$fixture_entry" "$@"
