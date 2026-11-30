@echo off
rem Opens Static Power System Billing Software from this folder (the local version).
rem The first time, and after an update, it prepares the software before opening it.
setlocal
cd /d "%~dp0"
title Static Power System Billing Software

rem Some editors set this, and it would stop the window from opening.
set "ELECTRON_RUN_AS_NODE="
set "PROGRAM=%~dp0node_modules\electron\dist\electron.exe"

rem The version that is ready, and the version in this folder.
set "HAVE="
set "WANT="
if exist "dist\version.txt" set /p HAVE=<"dist\version.txt"
for /f "tokens=2 delims=:, " %%v in ('findstr /b /c:"  \"version\":" package.json') do if not defined WANT set "WANT=%%~v"

if exist "%PROGRAM%" if exist "dist\main\index.cjs" if "%HAVE%"=="%WANT%" goto open

rem Never replace the software while it is open. Opening it again just shows its window.
if not exist "%PROGRAM%" goto prepare
powershell -NoProfile -Command "if (Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:PROGRAM }) { exit 1 }"
if errorlevel 1 goto open

:prepare
where npm >nul 2>nul
if errorlevel 1 goto nonode

if not exist "%PROGRAM%" (
  echo.
  echo  Setting up for the first time. This needs the internet and takes a few minutes.
  echo.
  call npm ci --no-audit --no-fund --loglevel=error
  if errorlevel 1 goto failed
)
echo  Preparing version %WANT%...
call npm run --silent build
if errorlevel 1 goto failed

:open
start "" "%PROGRAM%" "%~dp0."
exit /b 0

:nonode
if exist "%PROGRAM%" if exist "dist\main\index.cjs" goto open
echo.
echo  Node.js is needed the first time. Please install the LTS version
echo  from https://nodejs.org and then open this file again.
echo.
pause
exit /b 1

:failed
echo.
echo  The software could not be prepared. The message above says why.
echo  Your books are safe: they are kept in a different place.
echo.
pause
if exist "%PROGRAM%" if exist "dist\main\index.cjs" goto open
exit /b 1
