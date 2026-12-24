@echo off
setlocal EnableExtensions

set "ROOT_DIR=%~dp0.."
pushd "%ROOT_DIR%" >nul || exit /b 1

if "%~1"=="" (
  echo Usage: scripts\run-with-vs-env.cmd command [args...]
  echo Example: scripts\run-with-vs-env.cmd corepack pnpm tauri:dev
  popd >nul
  exit /b 2
)

set "PROGRAM_FILES_X86=%ProgramFiles(x86)%"
if "%PROGRAM_FILES_X86%"=="" (
  echo ERROR: ProgramFiles^(x86^) is not defined. This wrapper is Windows-only.
  popd >nul
  exit /b 1
)

set "VSWHERE=%PROGRAM_FILES_X86%\Microsoft Visual Studio\Installer\vswhere.exe"
if not exist "%VSWHERE%" (
  echo ERROR: vswhere.exe was not found at "%VSWHERE%".
  echo Install Visual Studio 2022 Build Tools with "Desktop development with C++".
  popd >nul
  exit /b 1
)

set "VSINSTALL="
for /f "usebackq tokens=*" %%I in (`"%VSWHERE%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do (
  set "VSINSTALL=%%I"
)

if not defined VSINSTALL (
  echo ERROR: Visual Studio Build Tools with MSVC x64/x86 tools were not found.
  echo Open Visual Studio Installer and install "Desktop development with C++".
  popd >nul
  exit /b 1
)

set "VSDEVCMD=%VSINSTALL%\Common7\Tools\VsDevCmd.bat"
if not exist "%VSDEVCMD%" (
  echo ERROR: VsDevCmd.bat was not found at "%VSDEVCMD%".
  popd >nul
  exit /b 1
)

call "%VSDEVCMD%" -arch=amd64 -host_arch=amd64 >nul
if errorlevel 1 (
  echo ERROR: VsDevCmd.bat failed to initialize the amd64 toolchain.
  popd >nul
  exit /b 1
)

where link.exe >nul 2>nul
if errorlevel 1 (
  echo ERROR: link.exe is still not available after VsDevCmd.bat.
  popd >nul
  exit /b 1
)

%*
set "EXITCODE=%ERRORLEVEL%"
popd >nul
exit /b %EXITCODE%
