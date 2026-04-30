#!/bin/bash
set -euo pipefail

# ---------------------------------------------------------------------------
# WSL Repair CLI Smoke Test
#
# Validates the full CLI → Bun → worker → SQLite chain in a real Linux (WSL)
# environment with an isolated data directory. Run AFTER automated bun:test
# tests pass on the Windows side.
#
# Prerequisites:
#   - WSL with Node.js and Bun installed
#   - claude-mem built and installed (npm run build-and-sync)
#   - CLAUDE_MEM_DATA_DIR set to an isolated directory
#   - CLAUDE_MEM_WORKER_PORT set to an unused high port
#
# Usage:
#   export CLAUDE_MEM_DATA_DIR="$HOME/.claude-mem-smoke-test"
#   export CLAUDE_MEM_WORKER_PORT=38999
#   ./scripts/wsl-repair-smoke.sh
# ---------------------------------------------------------------------------

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
NC='\033[0m'

PASS=0
FAIL=0

# Required env vars — abort if not set
: "${CLAUDE_MEM_DATA_DIR:?ERROR: CLAUDE_MEM_DATA_DIR is not set. Run: export CLAUDE_MEM_DATA_DIR=\"\$HOME/.claude-mem-smoke-test\"}"
: "${CLAUDE_MEM_WORKER_PORT:?ERROR: CLAUDE_MEM_WORKER_PORT is not set. Run: export CLAUDE_MEM_WORKER_PORT=38999}"

echo "============================================================"
echo "  Repair CLI WSL Smoke Test"
echo "============================================================"
echo ""
echo "  Data dir:  $CLAUDE_MEM_DATA_DIR"
echo "  Port:      $CLAUDE_MEM_WORKER_PORT"
echo ""

# Safety check: refuse to run against the real data directory
if [[ "$CLAUDE_MEM_DATA_DIR" == "$HOME/.claude-mem" ]]; then
  echo -e "${RED}ABORT: CLAUDE_MEM_DATA_DIR points to the real data directory.${NC}"
  echo "  Use an isolated directory like \$HOME/.claude-mem-smoke-test"
  exit 1
fi

run_test() {
  local name="$1"
  shift
  echo ""
  echo -e "${YELLOW}=== $name ===${NC}"
  echo "  Running: $*"
  if "$@"; then
    echo -e "  ${GREEN}PASS${NC}"
    PASS=$((PASS + 1))
  else
    echo -e "  ${RED}FAIL (exit code $?)${NC}"
    FAIL=$((FAIL + 1))
  fi
}

# 1. diagnose (read-only, works even with no data)
run_test "diagnose" npx claude-mem repair diagnose --json

# 1b. backup (recovery snapshot, no live DB changes)
run_test "backup" npx claude-mem repair backup --json

# 2. compact (preview — no mutation)
run_test "compact preview" npx claude-mem repair compact

# 3. compact --apply (creates backup, compacts DB)
run_test "compact --apply" npx claude-mem repair compact --apply --json

# 4. migrate (preview — no mutation)
run_test "migrate preview" npx claude-mem repair migrate

# 5. migrate --apply (runs SQLite migrations, rebuilds Chroma)
run_test "migrate --apply" npx claude-mem repair migrate --apply --json

# 6. worker-running guard: compact --apply must be refused while worker is running
echo ""
echo -e "${YELLOW}=== worker-running guard ===${NC}"
npx claude-mem start
sleep 2

echo ""
echo -e "${YELLOW}=== backup while worker running ===${NC}"
if npx claude-mem repair backup --json 2>&1; then
  echo -e "  ${GREEN}PASS: backup allowed while worker is running${NC}"
  PASS=$((PASS + 1))
else
  echo -e "  ${RED}FAIL: backup should succeed while worker is running${NC}"
  FAIL=$((FAIL + 1))
fi

if npx claude-mem repair compact --apply 2>&1; then
  echo -e "  ${RED}FAIL: compact --apply should have been refused while worker is running${NC}"
  ((FAIL++))
else
  echo -e "  ${GREEN}PASS: compact --apply correctly refused while worker is running${NC}"
  ((PASS++))
fi
npx claude-mem stop

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
echo ""
echo "============================================================"
echo -e "  Results:  ${GREEN}${PASS} passed${NC},  ${RED}${FAIL} failed${NC}"
echo "============================================================"

if [[ $FAIL -gt 0 ]]; then
  exit 1
fi

echo ""
echo -e "${GREEN}All smoke tests passed.${NC}"
echo ""
echo "Next: manually verify UX (output readability, error messages, help text)."
echo "  npx claude-mem --help"
echo "  npx claude-mem repair"
echo "  npx claude-mem repair diagnose"
echo "  npx claude-mem repair compact"
echo ""
echo "Cleanup when done:"
echo "  rm -rf \"$CLAUDE_MEM_DATA_DIR\""
echo "  unset CLAUDE_MEM_DATA_DIR CLAUDE_MEM_WORKER_PORT"
