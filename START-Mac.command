#!/usr/bin/env bash
# Sansqrit Visual v4.0.0 — One-Click macOS Launcher (Double-click in Finder or run ./START-Mac.command)
# Builds the native macOS Rust engine (rust/bin/sqv-engine) if needed, starts the local server,
# and opens Sansqrit Visual automatically in your default browser.

set -u

# 1. Always run from the repository folder (Finder launches .command scripts in $HOME)
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT" || exit 1

# 2. Ensure Homebrew (Apple Silicon & Intel), Rust/Cargo, and nvm are on PATH
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.cargo/bin:$PATH"
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck source=/dev/null
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true
fi

CYAN='\033[0;36m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
BOLD='\033[1m'
NC='\033[0m'

pause_exit() {
  local code="${1:-1}"
  echo ""
  read -r -p "  Press Enter to close this window..." _ || true
  exit "$code"
}

echo ""
echo -e "${CYAN}${BOLD}  ╔══════════════════════════════════════════════╗"
echo -e "  ║  SANSQRIT VISUAL v4.0.0 — macOS Launcher     ║"
echo -e "  ║  Quantum 3D | Circuits | Matrix | BPMN | ETL ║"
echo -e "  ╚══════════════════════════════════════════════╝${NC}"
echo ""

# 3. Verify Node.js (v22.5+ recommended for built-in node:sqlite & permission sandbox)
if ! command -v node >/dev/null 2>&1; then
  echo -e "${YELLOW}  Node.js was not found.${NC}"
  if command -v brew >/dev/null 2>&1; then
    echo -e "  Installing Node.js via Homebrew..."
    brew install node || { echo -e "${RED}  Failed to install Node.js.${NC}"; pause_exit 1; }
  else
    echo -e "${RED}  Please install Node.js 22+ (or 24 LTS) from https://nodejs.org and double-click again.${NC}"
    pause_exit 1
  fi
fi

NODE_VER="$(node --version)"
NODE_MAJOR="$(printf '%s' "$NODE_VER" | sed -E 's/^v([0-9]+).*/\1/')"
if [ "${NODE_MAJOR:-0}" -lt 22 ]; then
  echo -e "${YELLOW}  Warning: Node.js $NODE_VER detected; Node.js 22.5+ (24 LTS) is recommended for full SQLite & sandbox features.${NC}"
else
  echo -e "  ${GREEN}[OK]${NC} Node.js $NODE_VER ($(command -v node))"
fi

# 4. Detect Python 3 (optional — enables Terminal, notebooks, and Python blocks)
PY_BIN=""
if [ -n "${SANSQRIT_PYTHON:-}" ] && [ -x "${SANSQRIT_PYTHON}" ]; then
  PY_BIN="$SANSQRIT_PYTHON"
elif [ -n "${SQV_PYTHON:-}" ] && [ -x "${SQV_PYTHON}" ]; then
  PY_BIN="$SQV_PYTHON"
elif [ -x "$ROOT/.venv/bin/python" ]; then
  PY_BIN="$ROOT/.venv/bin/python"
elif command -v python3 >/dev/null 2>&1; then
  PY_BIN="$(command -v python3)"
fi

if [ -n "$PY_BIN" ]; then
  export SQV_PYTHON="$PY_BIN"
  export SANSQRIT_PYTHON="$PY_BIN"
  echo -e "  ${GREEN}[OK]${NC} Python $("$PY_BIN" --version 2>&1) ($PY_BIN)"
else
  echo -e "  ${YELLOW}[INFO]${NC} Python 3 not found (core Quantum 3D, Circuits, Flows & Rust Engine still run offline)."
fi

# 5. Ensure native macOS Rust engine binary exists & runs on this Mac architecture
ENGINE_BIN="$ROOT/rust/bin/sqv-engine"
NEEDS_BUILD=0
if [ ! -x "$ENGINE_BIN" ]; then
  NEEDS_BUILD=1
elif ! "$ENGINE_BIN" list >/dev/null 2>&1; then
  NEEDS_BUILD=1
fi

if [ "$NEEDS_BUILD" -eq 1 ]; then
  echo ""
  echo -e "  ${CYAN}Building native macOS Rust engine (offline, zero external crates)...${NC}"
  if ! command -v cargo >/dev/null 2>&1; then
    echo -e "${YELLOW}  Rust (cargo) is not installed yet.${NC}"
    if command -v curl >/dev/null 2>&1; then
      echo -e "  Installing Rust toolchain via rustup..."
      curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y || {
        echo -e "${RED}  Failed to install Rust. Install manually from https://rustup.rs and re-run.${NC}"
        pause_exit 1
      }
      export PATH="$HOME/.cargo/bin:$PATH"
    else
      echo -e "${RED}  Install Rust from https://rustup.rs and double-click again.${NC}"
      pause_exit 1
    fi
  fi
  echo -e "  ${GREEN}[OK]${NC} $(rustc --version)"
  node "$ROOT/scripts/build_engine.mjs" || {
    echo -e "${RED}  Rust engine build failed.${NC}"
    pause_exit 1
  }
  chmod +x "$ENGINE_BIN" 2>/dev/null || true
fi

export SQV_ENGINE="$ENGINE_BIN"
echo -e "  ${GREEN}[OK]${NC} Native Rust engine ready ($ENGINE_BIN)"

# 6. Pick port (default 3456; if Sansqrit Visual is already running there, just open it!)
PORT="${PORT:-3456}"
if command -v lsof >/dev/null 2>&1 && lsof -ti "tcp:$PORT" >/dev/null 2>&1; then
  if command -v curl >/dev/null 2>&1 && curl -sf "http://127.0.0.1:$PORT/api/v4/session" >/dev/null 2>&1; then
    echo ""
    echo -e "  ${GREEN}[OK]${NC} Sansqrit Visual is already running on http://localhost:$PORT"
    echo -e "  Opening in your browser..."
    if command -v open >/dev/null 2>&1; then open "http://localhost:$PORT"; fi
    exit 0
  fi
  # Occupied by another service — pick the next free port automatically
  while lsof -ti "tcp:$PORT" >/dev/null 2>&1; do
    PORT=$((PORT + 1))
  done
  echo -e "  ${YELLOW}[INFO]${NC} Default port busy; using http://localhost:$PORT"
fi

export PORT
echo ""
echo -e "  ${CYAN}${BOLD}Starting Sansqrit Visual at http://localhost:$PORT ...${NC}"
echo -e "  (Keep this Terminal window open while using the app; press Ctrl+C to stop.)"
echo ""

# 7. Auto-open browser as soon as the server responds
(
  for _ in $(seq 1 40); do
    if command -v curl >/dev/null 2>&1 && curl -sf "http://127.0.0.1:$PORT/api/v4/session" >/dev/null 2>&1; then
      if command -v open >/dev/null 2>&1; then open "http://localhost:$PORT"
      elif command -v xdg-open >/dev/null 2>&1; then xdg-open "http://localhost:$PORT"
      fi
      exit 0
    fi
    sleep 0.5
  done
) &
OPENER_PID=$!

cleanup() {
  kill "$OPENER_PID" >/dev/null 2>&1 || true
}
trap cleanup EXIT

node "$ROOT/src/server/server.js"
EXIT_CODE=$?
if [ "$EXIT_CODE" -ne 0 ]; then
  echo ""
  echo -e "${RED}  Server exited with code $EXIT_CODE.${NC}"
  pause_exit "$EXIT_CODE"
fi
