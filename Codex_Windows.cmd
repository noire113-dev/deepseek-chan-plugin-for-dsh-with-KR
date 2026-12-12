@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem Keep non-ASCII paths in the Unicode environment, never in PowerShell source.
set "DSC_ROOT=%~dp0"
set "DSC_TEST=0"
if /i "%~1"=="--test" set "DSC_TEST=1"
if not "%~1"=="" if "%DSC_TEST%"=="0" goto usage
if not "%~2"=="" goto usage
set "ELECTRON_RUN_AS_NODE="
set "NODE_OPTIONS="
set "NODE_PATH="
set "DSC_PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%DSC_PS%" set "DSC_PS=%ProgramFiles%\PowerShell\7\pwsh.exe"
if not exist "%DSC_PS%" (
  echo Windows PowerShell 5.1 or PowerShell 7 is required.
  goto failed
)

rem Run the commands below directly. No profile, elevation or policy changes.
rem The pinned SHA-256 values come from v45.7.0/SHASUMS256.txt on GitHub.
"%DSC_PS%" -NoLogo -NoProfile -NonInteractive -Command ^
  "$ErrorActionPreference = 'Stop';" ^
  "try {" ^
  "  $root = $env:DSC_ROOT; $test = $env:DSC_TEST -eq '1';" ^
  "  foreach ($file in 'pet\package.json','pet\main.cjs','codex\host.cjs','assets\model\model.moc3','assets\dsc.js') {" ^
  "    if (![IO.File]::Exists([IO.Path]::Combine($root, $file))) { throw ('Extract the full repository ZIP first. Missing: ' + $file) }" ^
  "  }" ^
  "  $cpu = [Environment]::GetEnvironmentVariable('PROCESSOR_ARCHITECTURE','Machine');" ^
  "  if (!$cpu) { $cpu = $env:PROCESSOR_ARCHITEW6432 }" ^
  "  if (!$cpu) { $cpu = $env:PROCESSOR_ARCHITECTURE }" ^
  "  $version = '45.7.0';" ^
  "  switch ($cpu) {" ^
  "    'AMD64' { $arch = 'x64'; $sha = '911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82' }" ^
  "    'ARM64' { $arch = 'arm64'; $sha = 'b4756526bc623e05e30449d5b514f7bd80e4b0c9179bffd0ef3898d88b6f3c4f' }" ^
  "    default { throw 'Use Windows 10 or 11 on x64 or ARM64.' }" ^
  "  }" ^
  "  $local = [Environment]::GetFolderPath('LocalApplicationData');" ^
  "  if (!$local) { throw 'Cannot locate the local application data folder.' }" ^
  "  $base = [IO.Path]::Combine($local, 'DeepSeekChan Codex', 'Electron');" ^
  "  $cache = [IO.Path]::Combine($base, ($version + '-' + $arch));" ^
  "  $exe = [IO.Path]::Combine($cache, 'electron.exe');" ^
  "  $stamp = '.dsc-archive-sha256';" ^
  "  if (![IO.Directory]::Exists($cache)) {" ^
  "    Write-Host ('Downloading Electron ' + $version + ' for ' + $arch + ' from GitHub...');" ^
  "    $tmp = [IO.Path]::Combine($base, ('get-' + [guid]::NewGuid().ToString('N')));" ^
  "    [void][IO.Directory]::CreateDirectory($tmp);" ^
  "    try {" ^
  "      $zip = [IO.Path]::Combine($tmp,'runtime.zip'); $out = [IO.Path]::Combine($tmp,'unpacked');" ^
  "      $uri = [uri]('https://github.com/electron/electron/releases/download/v' + $version + '/electron-v' + $version + '-win32-' + $arch + '.zip');" ^
  "      Add-Type -AssemblyName System.Net.Http;" ^
  "      if ($PSVersionTable.PSVersion.Major -eq 5) { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 }" ^
  "      $handler = [Net.Http.HttpClientHandler]::new(); $handler.AllowAutoRedirect = $false;" ^
  "      $client = [Net.Http.HttpClient]::new($handler); $client.Timeout = [timespan]::FromMinutes(10);" ^
  "      try {" ^
  "        foreach ($hop in 1..5) {" ^
  "          if ($uri.Scheme -ne 'https') { throw 'The download was redirected away from HTTPS.' }" ^
  "          $res = $client.GetAsync($uri).GetAwaiter().GetResult();" ^
  "          try {" ^
  "            if ([int]$res.StatusCode -in 301,302,303,307,308) { $uri = [uri]::new($uri,$res.Headers.Location); continue }" ^
  "            [void]$res.EnsureSuccessStatusCode();" ^
  "            $stream = [IO.File]::OpenWrite($zip);" ^
  "            try { [void]$res.Content.CopyToAsync($stream).GetAwaiter().GetResult() } finally { $stream.Dispose() }" ^
  "            break;" ^
  "          } finally { $res.Dispose() }" ^
  "        }" ^
  "      } finally { $client.Dispose() }" ^
  "      if (![IO.File]::Exists($zip)) { throw 'Too many GitHub redirects. Check your network.' }" ^
  "      if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $sha) { throw 'SHA-256 mismatch. Download rejected. Check your network and try again.' }" ^
  "      Add-Type -AssemblyName System.IO.Compression.FileSystem;" ^
  "      [IO.Compression.ZipFile]::ExtractToDirectory($zip,$out);" ^
  "      if (![IO.File]::Exists([IO.Path]::Combine($out,'electron.exe'))) { throw 'Incomplete Electron archive.' }" ^
  "      [IO.File]::WriteAllText([IO.Path]::Combine($out,$stamp),$sha);" ^
  "      try { [IO.Directory]::Move($out,$cache) } catch [IO.IOException] { if (![IO.Directory]::Exists($cache)) { throw } }" ^
  "    } finally { [IO.Directory]::Delete($tmp,$true) }" ^
  "  }" ^
  "  $marker = [IO.Path]::Combine($cache,$stamp);" ^
  "  if (![IO.File]::Exists($exe) -or ![IO.File]::Exists($marker) -or [IO.File]::ReadAllText($marker) -ne $sha) {" ^
  "    throw ('Unexpected cache contents. Close Electron, move this folder aside and try again: ' + $cache)" ^
  "  }" ^
  "  $start = [Diagnostics.ProcessStartInfo]::new(); $start.FileName = $exe; $start.WorkingDirectory = $root;" ^
  "  $start.UseShellExecute = $false;" ^
  "  $start.Arguments = [string][char]34 + [IO.Path]::Combine($root,'pet') + [char]34 + ' --codex-companion';" ^
  "  if ($test) {" ^
  "    $testDir = [IO.Path]::Combine([IO.Path]::GetTempPath(), ('chan-check-' + [guid]::NewGuid().ToString('N')));" ^
  "    [void][IO.Directory]::CreateDirectory($testDir);" ^
  "    $start.EnvironmentVariables['DSC_SMOKE_TEMP'] = $testDir;" ^
  "    $start.Arguments += ' --codex-smoke';" ^
  "  }" ^
  "  $proc = [Diagnostics.Process]::Start($start);" ^
  "  if ($test) { $proc.WaitForExit(); $result = $proc.ExitCode; try { [IO.Directory]::Delete($testDir,$true) } catch { Write-Warning 'Test cache is still in use.' }; exit $result }" ^
  "  if ($proc.WaitForExit(1200) -and $proc.ExitCode -ne 0) { throw 'Electron stopped. Run Codex_Windows.cmd --test for diagnostics.' }" ^
  "  exit 0;" ^
  "} catch { Write-Host ('Could not start DeepSeekChan: ' + $_.Exception.GetBaseException().Message) -ForegroundColor Red; exit 1 }"
set "DSC_EXIT=%ERRORLEVEL%"
if "%DSC_TEST%"=="1" exit /b %DSC_EXIT%
if "%DSC_EXIT%"=="0" exit /b 0
:failed
echo Check GitHub access, available disk space, and that the repository was extracted.
if "%DSC_TEST%"=="0" pause
exit /b 1
:usage
echo Usage: Codex_Windows.cmd [--test]
exit /b 2
