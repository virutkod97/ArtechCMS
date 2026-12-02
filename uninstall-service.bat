@echo off
REM ===== ArtechCMS - go Windows Service =====
REM Chuot phai -> "Run as administrator"
setlocal EnableDelayedExpansion
cd /d "%~dp0"

net session >nul 2>&1
if errorlevel 1 (
  echo [!] Can chay bang quyen Administrator.
  pause & exit /b 1
)

set "NSSM=%CD%\nssm.exe"
if not exist "!NSSM!" ( where nssm >nul 2>&1 && for /f "delims=" %%i in ('where nssm') do set "NSSM=%%i" )

echo [*] Dung va go dich vu ArtechCMS ...
if exist "!NSSM!" (
  "!NSSM!" stop ArtechCMS >nul 2>&1
  "!NSSM!" remove ArtechCMS confirm >nul 2>&1
)
REM don luon cac ban cu neu con
sc stop ArtechCMS >nul 2>&1
sc delete ArtechCMS >nul 2>&1
schtasks /End /TN ArtechCMS >nul 2>&1
schtasks /Delete /TN ArtechCMS /F >nul 2>&1
taskkill /F /IM python.exe >nul 2>&1
taskkill /F /IM pythonw.exe >nul 2>&1

echo [*] Da go. Du lieu trong data\ va recordings\ van duoc giu.
pause
