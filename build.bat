@echo off
chcp 65001 >nul
echo ========================================
echo   PDM Reader — Build Script
echo ========================================
echo.

REM Check Node.js
where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js not found. Please install Node.js first.
    pause
    exit /b 1
)

echo [1/2] Installing npm dependencies (lockfile-pinned)...
call npm ci
if errorlevel 1 (
    echo [ERROR] npm ci failed.
    pause
    exit /b 1
)

echo.
echo [2/2] Building Electron app...
call npm run build
if errorlevel 1 (
    echo [ERROR] Build failed.
    pause
    exit /b 1
)

echo.
echo Done! Output: dist\
echo.
pause
