@echo off
setlocal DisableDelayedExpansion
set "NODE_OPTIONS="
set "NODE_PATH="
set "LUNA_PERSONAL_CHECK="
set "LUNA_PHYSICAL_SCENARIO="
set "LUNA_E2E_USER_DATA_DIR="
set "LUNA_PERSONAL_HOME="
set "ELECTRON_RUN_AS_NODE="
set "VITE_DEV_SERVER_URL="
"%~dp0runtime\node.exe" "%~dp0apps\luna-personal\scripts\personal-launch.mjs"
exit /b %errorlevel%
