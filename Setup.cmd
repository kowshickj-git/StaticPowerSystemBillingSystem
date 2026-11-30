@echo off
rem Sets up Static Power System Billing Software on this computer. Double-click this file.
setlocal
title Static Power System Billing Software - Setup

rem Some editors set this, and it would stop the window from opening.
set "ELECTRON_RUN_AS_NODE="
set "BASE=%~dp0"

rem The unpacked ZIP has "setup" next to this file. The copy inside "project" uses the same one.
if not exist "%BASE%setup\main.cjs" if exist "%BASE%..\setup\main.cjs" set "BASE=%~dp0..\"
set "RUN=%BASE%project\node_modules\electron\dist\electron.exe"
if exist "%BASE%setup\main.cjs" if exist "%RUN%" goto ready
if exist "%~dp0package.json" goto source

echo.
echo   Please unpack the whole ZIP file first:
echo.
echo   1. Close this window.
echo   2. Right-click the ZIP file and choose "Extract All".
echo   3. Open the new folder and double-click Setup.
echo.
pause
exit /b 4

:ready
rem It needs a 64-bit Windows 10 or 11.
set "ARCH=%PROCESSOR_ARCHITEW6432%"
if not defined ARCH set "ARCH=%PROCESSOR_ARCHITECTURE%"
if /i "%ARCH%"=="x86" goto old
"%SystemRoot%\System32\reg.exe" query "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion" /v CurrentMajorVersionNumber >nul 2>nul
if errorlevel 1 goto old

rem With --silent there is no window, and the exit code tells the result.
for %%a in (%*) do if /i "%%~a"=="--silent" goto quiet
ver >nul
start "" "%RUN%" "%BASE%setup" %*
if errorlevel 1 goto blocked
exit /b 0

:quiet
start "" /wait "%RUN%" "%BASE%setup" %*
exit /b %errorlevel%

:old
echo.
echo   This software needs a 64-bit Windows 10 or Windows 11.
echo.
pause
exit /b 7

:blocked
echo.
echo   Windows did not let Setup start. Open "Read me first" in this folder:
echo   it explains what you can do.
echo.
pause
exit /b 2

:source
rem This folder has the source code only, as GitHub's "Download ZIP" gives it. The ready-made
rem Setup ZIP of the same version is downloaded, checked and opened instead.
cd /d "%~dp0"
set "WANT="
for /f "tokens=2 delims=:, " %%v in ('findstr /b /c:"  \"version\":" package.json') do if not defined WANT set "WANT=%%~v"
set "NAME=Static-Power-System-Billing-Software-%WANT%-Setup.zip"
set "FROM=https://github.com/kowshickj-git/StaticPowerSystemBillingSystem/releases/download/v%WANT%"
set "WORK=%TEMP%\Static Power System Setup %WANT%"
echo.
echo   This folder has the source code of version %WANT%.
echo   The ready-made Setup (about 240 MB) has to be downloaded from GitHub.
echo.
choice /c YN /m "  Download it now"
if errorlevel 2 exit /b 1
if not exist "%WORK%" mkdir "%WORK%"
echo.
"%SystemRoot%\System32\curl.exe" -fL --retry 3 --progress-bar -o "%WORK%\%NAME%" "%FROM%/%NAME%"
if errorlevel 1 goto nodownload
"%SystemRoot%\System32\curl.exe" -fsSL --retry 3 -o "%WORK%\SHA256.txt" "%FROM%/SHA256.txt"
if errorlevel 1 goto nodownload

echo   Checking it...
set "HASH="
for /f "skip=1 delims=" %%h in ('%SystemRoot%\System32\certutil.exe -hashfile "%WORK%\%NAME%" SHA256') do if not defined HASH set "HASH=%%h"
if not defined HASH goto nodownload
set "HASH=%HASH: =%"
findstr /i /b /c:"%HASH%  %NAME%" "%WORK%\SHA256.txt" >nul
if errorlevel 1 goto damaged

echo   Unpacking it...
"%SystemRoot%\System32\tar.exe" -xf "%WORK%\%NAME%" -C "%WORK%"
if errorlevel 1 goto damaged
set "NEXT=%WORK%\Static Power System Billing Software %WANT%\Setup.cmd"
if not exist "%NEXT%" goto damaged
call "%NEXT%" %*
exit /b %errorlevel%

:nodownload
echo.
echo   It could not be downloaded. Check the internet connection and try again,
echo   or get the Setup ZIP from the person who gave you this folder.
echo.
pause
exit /b 1

:damaged
echo.
echo   The download is damaged. Please try again.
echo.
pause
exit /b 1
