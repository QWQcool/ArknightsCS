@echo off
setlocal
chcp 65001 >nul
title ArknightsCS Restore Official PC Client

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

tasklist /FI "IMAGENAME eq Arknights.exe" 2>nul | find /I "Arknights.exe" >nul
if %ERRORLEVEL%==0 (
    echo [WARN] Arknights.exe is currently running.
    echo Please close the game before restoring the official DLL.
    if "%~1"=="" pause
    exit /b 1
)

if not exist "%ROOT%\client\ak_exe_filepath.txt" (
    echo [INFO] client\ak_exe_filepath.txt not found.
    echo The PC client appears to be already restored or not yet patched.
    if "%~1"=="" pause
    exit /b 0
)

where pwsh >nul 2>&1
if %ERRORLEVEL%==0 (
    set "PS_EXE=pwsh"
) else (
    set "PS_EXE=powershell"
)

"%PS_EXE%" -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\restore-pc.ps1"
set "EXIT_CODE=%ERRORLEVEL%"

if %EXIT_CODE%==0 (
    echo.
    echo [OK] Official PC client DLL restored successfully.
) else (
    echo.
    echo [ERROR] Restore failed with code %EXIT_CODE%.
)

if "%~1"=="" pause
exit /b %EXIT_CODE%
