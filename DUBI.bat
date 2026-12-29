@echo off
setlocal EnableExtensions
if /i "%~1"==":opener" goto :opener

title DUBI Server
color 0A
cd /d "%~dp0"
set "DUBI_URL=http://localhost:3000"

cls
echo.
echo   ==============================================================
echo.
echo                    D   U   B   I     S E R V E R
echo                  private chat . voice . video
echo.
echo   ==============================================================
echo.

echo   [1/4] Checking Node.js ...
where node >nul 2>&1
if errorlevel 1 (
  echo   [FAIL] Node.js was not found. Install it from https://nodejs.org and run this again.
  echo.
  pause
  exit /b 1
)
echo   [ OK ] Node.js is installed.

echo   [2/4] Checking packages ...
if not exist "node_modules\ws" (
  echo          Installing packages. This only happens once ...
  call npm install --omit=dev --no-fund --no-audit
  if errorlevel 1 (
    echo   [FAIL] Package install failed. Check your internet connection.
    echo.
    pause
    exit /b 1
  )
)
echo   [ OK ] Packages are ready.

echo   [3/4] Looking for a running server ...
curl -s -f "%DUBI_URL%/healthz" >nul 2>&1
if not errorlevel 1 (
  echo   [ OK ] DUBI is already running. Opening the app.
  call :openapp
  ping -n 4 127.0.0.1 >nul
  exit /b 0
)
echo   [ OK ] Port is free.

echo   [4/4] Starting DUBI ...
start "" /min cmd /c ""%~f0" :opener"
echo.
echo   The app opens by itself in a few seconds.
echo   Keep this window open while you use DUBI.
echo   Phone sign-in codes appear in this window. Press Ctrl+C to stop.
echo   --------------------------------------------------------------
echo.

if exist "start-local.ps1" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-local.ps1"
) else (
  node server.js
)

echo.
echo   DUBI has stopped.
echo.
pause
exit /b 0


:opener
set "DUBI_URL=http://localhost:3000"
for /l %%i in (1,1,60) do (
  curl -s -f "%DUBI_URL%/healthz" >nul 2>&1 && goto :ready
  ping -n 2 127.0.0.1 >nul
)
exit /b 1
:ready
call :openapp
exit /b 0


:openapp
rem 1) the installed DUBI app (Chrome and Edge put its shortcut in the Start menu)
set "LNK="
for /f "delims=" %%F in ('dir /s /b "%APPDATA%\Microsoft\Windows\Start Menu\Programs\DUBI.lnk" 2^>nul') do if not defined LNK set "LNK=%%F"
if defined LNK (
  start "" "%LNK%"
  goto :eof
)
rem 2) not installed yet: open it as an app window in Chrome
set "CHROME="
for %%P in ("%ProgramFiles%\Google\Chrome\Application\chrome.exe" "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" "%LocalAppData%\Google\Chrome\Application\chrome.exe") do if exist %%P if not defined CHROME set "CHROME=%%~P"
if defined CHROME (
  start "" "%CHROME%" --app=%DUBI_URL%
  goto :eof
)
rem 3) otherwise the default browser
start "" "%DUBI_URL%"
goto :eof