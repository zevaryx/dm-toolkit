@echo off
rem Starts the app with its own Node. All arguments go to the app.
rem Delayed expansion would change folder names that contain an exclamation mark.
setlocal EnableExtensions DisableDelayedExpansion
title DM Toolkit

if not defined DMTK_DATA set "DMTK_DATA=%LOCALAPPDATA%\DM Toolkit\data"
rem A backslash before the closing quote would escape the quote.
if "%DMTK_DATA:~-1%"=="\" set "DMTK_DATA=%DMTK_DATA%."

rem What messages tell people to type. The quotes here become part of the value.
set DMTK_COMMAND="%~f0"

"%~dp0node\node.exe" --disable-warning=ExperimentalWarning "%~dp0src\server\main.ts" --data "%DMTK_DATA%" %*
set "code=%errorlevel%"

rem The window closes when this ends, so leave time to read.
if not "%code%"=="0" goto wait
if "%~1"=="--reset-password" goto wait
goto end

:wait
echo.
pause

:end
exit /b %code%
