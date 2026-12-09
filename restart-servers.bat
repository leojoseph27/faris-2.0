@echo off
setlocal EnableExtensions
REM FARIS - restart all three dev services with one command.
REM   restart-servers.bat         staff on HTTPS :3300 (iPhone-ready) + admin :3220 + face :8000
REM   restart-servers.bat plain   staff on HTTP  :3300 (desktop only)
cd /d "%~dp0"

echo == Stopping anything already on :3300, :3220 and :8000 ...
call :killport 3300
call :killport 3220
call :killport 8000
ping -n 3 127.0.0.1 >nul

rem --- Python must exist or the face service cannot start at all --------
where python >nul 2>&1
if errorlevel 1 (
  echo FAILED  python was not found on PATH - the face recognition service
  echo         cannot start. Install Python 3 and re-run this script.
  set "FACEMISSING=1"
) else (
  set "FACEMISSING=0"
)

rem --- The staff URL depends on the mode; probes use STAFFURL only. -----
set "STAFFURL=http://localhost:3300/staff"
if /i "%~1"=="plain" goto plainmode

set "STAFFURL=https://localhost:3300/staff"
echo == Starting staff app on https://localhost:3300 ...
start "FARIS staff (dev)" /D "%~dp0staff-app" cmd /k npm run dev:lan:win
goto startadmin

:plainmode
echo == Starting staff app on http://localhost:3300 ...
start "FARIS staff (dev)" /D "%~dp0staff-app" cmd /k npm run dev

:startadmin
echo == Starting admin app on http://localhost:3220 ...
start "FARIS admin (dev)" /D "%~dp0admin-app" cmd /k npm run dev

if "%FACEMISSING%"=="1" goto waitup

rem --- The face service reads its own DATABASE_URL (the same Neon /
rem     local database the staff app uses). Inherit it from the staff
rem     app's env file without printing or copying its value. ----------
for /f "usebackq delims=" %%A in (`powershell -NoProfile -Command "(Select-String -Path '%~dp0staff-app\.env.local' -Pattern '^DATABASE_URL=(.*)$').Matches.Groups[1].Value"`) do set "DATABASE_URL=%%A"

echo == Starting face recognition service on http://localhost:8000 ...
start "FARIS face service" /D "%~dp0face-service" cmd /k python app.py

:waitup
echo.
echo == Waiting for the services to initialise ...
call :waitup "%STAFFURL%"                        15
call :waitup "http://localhost:3220/admin/login" 15
call :waitup "http://localhost:8000/health"      20

echo.
echo == Final status:
call :probe "%STAFFURL%"
call :probe "http://localhost:3220/admin/login"
call :probe "http://localhost:8000/health"

echo.
echo Done. Staff: %STAFFURL%
echo Admin: http://localhost:3220/admin/login
echo Face:  http://localhost:8000/health
echo Each service runs in its own window; close that window to stop it.
endlocal
goto :eof

rem --- killport: stop only the process LISTENING on the given port ------
:killport
for /f "tokens=5" %%A in ('netstat -ano -p tcp ^| findstr /C:":%1 " ^| findstr LISTENING') do taskkill /PID %%A /T /F >nul 2>&1
goto :eof

rem --- waitup: poll a URL until it answers or the budget runs out -------
rem %1 = URL, %2 = how many 3-second attempts
:waitup
set "WAITURL=%~1"
set /a ATTEMPTS=%2
:waitup_loop
curl -skf -o nul --max-time 3 "%WAITURL%"
if not errorlevel 1 (
  echo UP      %WAITURL%
  goto :eof
)
set /a ATTEMPTS-=1
if %ATTEMPTS% LEQ 0 (
  echo FAILED  %WAITURL% did not answer in time
  goto :eof
)
ping -n 4 127.0.0.1 >nul
goto waitup_loop

rem --- probe: one final UP or FAILED report for one URL -----------------
rem curl.exe ships with Windows 10+; -k accepts the self-signed dev cert.
rem A first failure is retried once (a dev server can be mid-compile).
:probe
curl -skf -o nul --max-time 8 "%~1"
if not errorlevel 1 (
  echo UP      %~1
  goto :eof
)
ping -n 3 127.0.0.1 >nul
curl -skf -o nul --max-time 8 "%~1"
if errorlevel 1 (
  echo FAILED  %~1
) else (
  echo UP      %~1
)
goto :eof
