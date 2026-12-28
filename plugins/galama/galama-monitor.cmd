@echo off
setlocal
rem Optional, local .NET Framework build. No download, policy change or admin rights.
set "CSC=%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%SystemRoot%\Microsoft.NET\Framework\v3.5\csc.exe"
if not exist "%CSC%" set "CSC=%SystemRoot%\Microsoft.NET\Framework\v2.0.50727\csc.exe"
if not exist "%CSC%" goto :compiler
if not defined LOCALAPPDATA goto :error
set "OUTDIR=%LOCALAPPDATA%\galama\Monitor"
if not exist "%OUTDIR%\" mkdir "%OUTDIR%"
if not exist "%OUTDIR%\" goto :error
set "OUTPUT=%OUTDIR%\galama-monitor.exe"
"%CSC%" /nologo /codepage:65001 /target:winexe /platform:anycpu /optimize+ /out:"%OUTPUT%" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /resource:"%~dp0art\glm.png",glm.png /resource:"%~dp0art\study.png",study.png /resource:"%~dp0art\focus.png",focus.png /resource:"%~dp0art\success.png",success.png "%~dp0monitor\Monitor.cs"
if errorlevel 1 goto :error
start "" "%OUTPUT%"
exit /b 0
:compiler
echo This optional monitor requires the Windows .NET Framework C# compiler.
pause
exit /b 1
:error
echo Cannot build the monitor. Close any running galama monitor and try again.
pause
exit /b 1
