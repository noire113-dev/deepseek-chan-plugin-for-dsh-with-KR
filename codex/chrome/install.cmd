@echo off
setlocal DisableDelayedExpansion
set "NoDefaultCurrentDirectoryInExePath=1"
set "DSC_PY=python.exe"
"%SystemRoot%\System32\where.exe" /Q "$PATH:py.exe" && set "DSC_PY=py.exe -3"
%DSC_PY% -I -X utf8 "%~dp0register.py" install
set "DSC_EXIT=%ERRORLEVEL%"
if not "%DSC_EXIT%"=="0" echo Check the error above and that Python 3.9 or later is installed.
pause
exit /b %DSC_EXIT%
