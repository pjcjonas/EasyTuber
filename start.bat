@echo off
REM Runs EASY-TUBER from source using pnpm (Tauri v2 if Rust is installed, or lightweight local server mode).
cd /d "%~dp0"
if not exist node_modules (
  echo Installing dependencies with pnpm, first run only...
  call pnpm install
)
cargo --version >nul 2>nul
if %ERRORLEVEL% EQU 0 (
  call pnpm run tauri:dev || call pnpm run start
) else (
  call pnpm run start
)
