#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.server.yml}"

cd "$ROOT_DIR"

if [[ ! -f "$COMPOSE_FILE" ]]; then
  echo "Compose file not found: $COMPOSE_FILE" >&2
  exit 1
fi

if [[ ! -f ".env" ]]; then
  echo ".env not found in $ROOT_DIR" >&2
  echo "Copy .env.server.example to .env before running deploy." >&2
  exit 1
fi

compose() {
  docker compose -f "$COMPOSE_FILE" "$@"
}

usage() {
  cat <<'EOF'
Usage:
  ops/deploy.sh up
  ops/deploy.sh build
  ops/deploy.sh pull
  ops/deploy.sh restart
  ops/deploy.sh down
  ops/deploy.sh logs [service]
  ops/deploy.sh ps
  ops/deploy.sh config

Commands:
  up       Build and start the stack in detached mode
  build    Rebuild images
  pull     Pull newer base images and service images
  restart  Restart the stack
  down     Stop the stack
  logs     Tail logs for all services or one service
  ps       Show service status
  config   Render merged compose config
EOF
}

cmd="${1:-up}"
arg="${2:-}"

case "$cmd" in
  up)
    compose up -d --build
    compose ps
    ;;
  build)
    compose build
    ;;
  pull)
    compose pull
    ;;
  restart)
    compose restart
    compose ps
    ;;
  down)
    compose down
    ;;
  logs)
    if [[ -n "$arg" ]]; then
      compose logs -f "$arg"
    else
      compose logs -f
    fi
    ;;
  ps)
    compose ps
    ;;
  config)
    compose config
    ;;
  help|-h|--help)
    usage
    ;;
  *)
    echo "Unknown command: $cmd" >&2
    usage >&2
    exit 1
    ;;
esac
