@echo off
setlocal DisableDelayedExpansion
rem Install this local marketplace in the Win7 Community profile only.
rem Pass the full path to ZCode-Win7.exe, or drag that file onto this script.
set "APP=%~f1"
if not defined APP set "APP=%~dp0..\ZCode-Win7.exe"
if not exist "%APP%" goto :usage
for %%I in ("%APP%") do set "APPNAME=%%~nxI"
if /I not "%APPNAME%"=="ZCode-Win7.exe" goto :usage
for %%I in ("%APP%") do set "CLI=%%~dpIresources\glm\zcode.cjs"
if not exist "%CLI%" goto :usage
if not exist "%~dp0.claude-plugin\marketplace.json" goto :usage
if not defined LOCALAPPDATA goto :failed
set "HOME=%LOCALAPPDATA%\ZCode-Win7"
set "USERPROFILE=%HOME%"
set "ZCODE_DATA_BASE_DIR=%HOME%"
set "ZCODE_HOME=%HOME%\.zcode"
set "ELECTRON_RUN_AS_NODE=1"
echo Installing galama for ZCode Win7 Community...
"%APP%" "%CLI%" plugins validate "%~dp0plugins\galama"
if errorlevel 1 goto :failed
"%APP%" "%CLI%" plugins marketplace add "%~dp0."
if errorlevel 1 goto :failed
"%APP%" "%CLI%" plugins install galama@galama-community
if errorlevel 1 goto :failed
echo Installed. Keep this folder. Restart ZCode to use galama. See README.md for the menu label.
if /I not "%~2"=="--quiet" pause
exit /b 0
:usage
echo Extract the full galama folder first.
echo Drag your ZCode-Win7.exe onto Install-galama.cmd or pass its path as argument 1.
if /I not "%~2"=="--quiet" pause
exit /b 2
:failed
echo Install failed. See README.md or add this local marketplace in ZCode.
if /I not "%~2"=="--quiet" pause
exit /b 1
