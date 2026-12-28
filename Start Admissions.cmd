@echo off
setlocal
cd /d "%~dp0"
set "ADMISSION_NODE=node"
if exist "build-wasi\runtime\node.exe" set "ADMISSION_NODE=%~dp0build-wasi\runtime\node.exe"
if not defined LAB_EXECUTABLE if not exist "build-wasi\offline-sync.wasm" (
  if exist "build\offline-sync.exe" set "LAB_EXECUTABLE=%~dp0build\offline-sync.exe"
  if exist "build\Release\offline-sync.exe" set "LAB_EXECUTABLE=%~dp0build\Release\offline-sync.exe"
)
"%ADMISSION_NODE%" --no-warnings live\start.mjs
if errorlevel 1 pause
