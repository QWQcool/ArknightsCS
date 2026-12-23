@echo off
setlocal
chcp 65001 >nul
title ArknightsCS PC Launcher

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

where pwsh >nul 2>&1
if %ERRORLEVEL%==0 (
    set "PS_EXE=pwsh"
) else (
    set "PS_EXE=powershell"
)

"%PS_EXE%" -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\launch-pc.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"

if not %EXIT_CODE%==0 (
    echo.
    echo [ERROR] Launcher exited with code %EXIT_CODE%.
    if "%~1"=="" pause
)

exit /b %EXIT_CODE%
