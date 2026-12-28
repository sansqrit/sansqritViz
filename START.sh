#!/usr/bin/env bash
# Sansqrit Visual v4.0.0 — macOS & Linux One-Click Launcher
# Delegates directly to START-Mac.command (works on both macOS and Linux).
ROOT="$(cd "$(dirname "$0")" && pwd)"
exec bash "$ROOT/START-Mac.command" "$@"
