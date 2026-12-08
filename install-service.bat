@echo off
REM ===== ArtechCMS - cai dat chay dang WINDOWS SERVICE (NSSM) - 1 click =====
REM Chuot phai -> "Run as administrator"
setlocal EnableDelayedExpansion
cd /d "%~dp0"

net session >nul 2>&1
if errorlevel 1 (
  echo [!] Can chay bang quyen Administrator.
  echo     Chuot phai vao install-service.bat -^> Run as administrator
  pause & exit /b 1
)

echo ============================================
echo   ArtechCMS - cai dat Windows Service
echo ============================================

REM 1) Python launcher
set "PYEXE="
where py >nul 2>&1 && set "PYEXE=py"
if not defined PYEXE ( where python >nul 2>&1 && set "PYEXE=python" )
if not defined PYEXE (
  echo [!] Khong tim thay Python. Cai Python 3.9+ tu https://www.python.org/downloads/
  pause & exit /b 1
)

REM 2) venv + thu vien
if not exist ".venv" (
  echo [*] Tao moi truong ao .venv ...
  %PYEXE% -m venv .venv
)
call .venv\Scripts\activate.bat
echo [*] Cai thu vien ...
python -m pip install --upgrade pip >nul
python -m pip install -r requirements.txt
if not exist "data" mkdir data

REM 3) Tim / tai NSSM (trinh boc dich vu)
set "NSSM=%CD%\nssm.exe"
if not exist "!NSSM!" ( where nssm >nul 2>&1 && for /f "delims=" %%i in ('where nssm') do set "NSSM=%%i" )
if not exist "!NSSM!" (
  echo [*] Tai NSSM ...
  set "ARCH=win32"
  if /I "%PROCESSOR_ARCHITECTURE%"=="AMD64" set "ARCH=win64"
  if /I "%PROCESSOR_ARCHITEW6432%"=="AMD64" set "ARCH=win64"
  powershell -NoProfile -ExecutionPolicy Bypass -Command "try{[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocol]::Tls12;$ErrorActionPreference='Stop';Invoke-WebRequest -UseBasicParsing 'https://nssm.cc/release/nssm-2.24.zip' -OutFile \"$env:TEMP\nssm.zip\";Expand-Archive -Force \"$env:TEMP\nssm.zip\" \"$env:TEMP\nssm_x\";Copy-Item \"$env:TEMP\nssm_x\nssm-2.24\%ARCH%\nssm.exe\" '.\nssm.exe' -Force}catch{exit 1}"
  set "NSSM=%CD%\nssm.exe"
)
if not exist "!NSSM!" (
  echo [!] Khong tai duoc NSSM ^(mang chan^). Hay tai thu cong:
  echo       https://nssm.cc/release/nssm-2.24.zip
  echo     Giai nen, chep file win64\nssm.exe vao thu muc nay roi chay lai.
  pause & exit /b 1
)

REM 4) CHECK + DON SACH TRIEN KHAI CU
echo [*] Kiem tra ban trien khai cu ...
set "FOUNDOLD="
schtasks /Query /TN ArtechCMS >nul 2>&1 && ( set "FOUNDOLD=1" & echo     - Tim thay Task Scheduler cu "ArtechCMS" )
sc query ArtechCMS >nul 2>&1 && ( set "FOUNDOLD=1" & echo     - Tim thay dich vu cu "ArtechCMS" )
if defined FOUNDOLD ( echo [*] Dang don sach ban cu ... ) else ( echo [*] Khong co ban cu - cai moi. )

REM 4a) Go Task Scheduler cu (ban chay nen bang schtasks)
schtasks /End /TN ArtechCMS >nul 2>&1
schtasks /Delete /TN ArtechCMS /F >nul 2>&1

REM 4b) Go dich vu cu (NSSM va/hoac pywin32)
"!NSSM!" stop ArtechCMS >nul 2>&1
"!NSSM!" remove ArtechCMS confirm >nul 2>&1
sc stop ArtechCMS >nul 2>&1
sc delete ArtechCMS >nul 2>&1

REM 4c) Dung dung cac tien trinh cu CHAY TU DUNG THU MUC NAY (khong dung cham python khac tren may)
echo [*] Dung tien trinh cu cua ArtechCMS ^(neu con^) ...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$d='%CD%'; Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and ($_.CommandLine -like ('*'+$d+'*')) -and ($_.Name -match 'python' -or $_.CommandLine -like '*app.py*' -or $_.CommandLine -like '*run-background.bat*') } | ForEach-Object { try{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }catch{} }" >nul 2>&1

REM 4d) Cho cong 8787 nha ra (toi da ~10s)
set /a _w=0
:waitport
netstat -ano | findstr /R /C:":8787 .*LISTENING" >nul 2>&1 || goto portfree
set /a _w+=1
if !_w! GEQ 10 goto portfree
ping -n 2 127.0.0.1 >nul
goto waitport
:portfree

REM 4e) Xoa file launcher cu khong con dung (neu ban cu de lai)
if exist "run-background.bat" del /q "run-background.bat" >nul 2>&1
if exist "service.py" del /q "service.py" >nul 2>&1

REM 5) Tao Windows Service
echo [*] Tao dich vu ArtechCMS ...
"!NSSM!" install ArtechCMS "%CD%\.venv\Scripts\python.exe" "app.py"
"!NSSM!" set ArtechCMS AppDirectory "%CD%"
"!NSSM!" set ArtechCMS DisplayName "ArtechCMS"
"!NSSM!" set ArtechCMS Description "ArtechCMS - tu dong tai ghi am Artech qua cong 6066"
"!NSSM!" set ArtechCMS Start SERVICE_AUTO_START
"!NSSM!" set ArtechCMS ObjectName LocalSystem
"!NSSM!" set ArtechCMS AppStdout "%CD%\data\service.log"
"!NSSM!" set ArtechCMS AppStderr "%CD%\data\service.log"
"!NSSM!" set ArtechCMS AppRotateFiles 1
"!NSSM!" set ArtechCMS AppRotateBytes 2097152
REM Tu khoi dong lai khi app thoat (ke ca sau khi bam Cap nhat -> thoat ma 3)
"!NSSM!" set ArtechCMS AppExit Default Restart
"!NSSM!" set ArtechCMS AppRestartDelay 2000

REM 6) Chay ngay
"!NSSM!" start ArtechCMS

echo.
echo [*] Xong. ArtechCMS da chay dang Windows Service ^(tu bat khi khoi dong Windows^).
echo     Mo trinh duyet: https://localhost:8787  ^(doi vai giay cho lan dau^)
echo     Quan ly dich vu: services.msc  -^>  ten "ArtechCMS"
echo         hoac:  nssm start^|stop^|restart ArtechCMS
echo     Nhat ky:  data\service.log
echo     Go cai:   uninstall-service.bat
pause
