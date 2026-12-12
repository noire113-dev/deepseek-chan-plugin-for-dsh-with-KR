@echo off
setlocal DisableDelayedExpansion
set "NoDefaultCurrentDirectoryInExePath=1"
set "DSC_PY=python.exe"
"%SystemRoot%\System32\where.exe" /Q "$PATH:py.exe" && set "DSC_PY=py.exe -3"
%DSC_PY% -I -X utf8 "%~dp0chrome-native-host.py" "%~1"
