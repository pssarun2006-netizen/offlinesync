@echo off
setlocal
cd /d "%~dp0"
if not exist "build-wasi\offline-sync.wasm" (
  if exist "build\Release\offline-sync.exe" goto native_release
  if exist "build\offline-sync.exe" goto native
)
set "LAB_NODE=node"
if exist "build-wasi\runtime\node.exe" set "LAB_NODE=%~dp0build-wasi\runtime\node.exe"
"%LAB_NODE%" --no-warnings tools\serve-wasi.mjs build-wasi\offline-sync.wasm 8080
if errorlevel 1 pause
exit /b
:native_release
"build\Release\offline-sync.exe" serve
if errorlevel 1 pause
exit /b
:native
"build\offline-sync.exe" serve
if errorlevel 1 pause
