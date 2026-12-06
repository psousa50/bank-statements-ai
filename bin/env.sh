#!/bin/bash
ROOT_DIR="$(git rev-parse --show-toplevel)"

if [ ! -f "$ROOT_DIR/.env" ]; then
  echo "Missing $ROOT_DIR/.env - run 'pnpm config:generate' to create it from config/settings.local.yaml" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
source "$ROOT_DIR/.env"
set +a

export TEST_DATABASE_URL="postgresql+psycopg://postgres:postgres@localhost:15432/bank_statements_test"
