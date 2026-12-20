@echo off
setlocal enabledelayedexpansion

echo ============================================
echo   ArthaLedger - Windows Executable Builder
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is not installed.
  echo Please install Node.js LTS from https://nodejs.org/ and run this script again.
  pause
  exit /b 1
)

echo [1/4] Installing project dependencies...
call npm install
if errorlevel 1 goto :fail

echo [2/4] Building web frontend (dist/)...
call npm run build
if errorlevel 1 goto :fail

echo [3/4] Bundling Express server for desktop runtime...
if exist build-electron rmdir /s /q build-electron
mkdir build-electron
call npx esbuild server.ts --bundle --platform=node --format=esm --external:vite --banner:js="import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" --outfile=build-electron/server.mjs
if errorlevel 1 goto :fail
xcopy /E /I /Y dist build-electron\dist >nul
if errorlevel 1 goto :fail

echo [4/4] Packaging Windows installer and portable .exe...
if exist release rmdir /s /q release
call npm install --no-save electron electron-builder
if errorlevel 1 goto :fail
call npx electron-builder --win --x64 --config electron-builder.json
if errorlevel 1 goto :fail

echo.
echo ============================================
echo   DONE! Your Windows executables are ready:
echo   Folder: %CD%\release\
echo ============================================
dir /b release\*.exe
echo.
pause
exit /b 0

:fail
echo.
echo [ERROR] Build failed. Check the messages above.
pause
exit /b 1
