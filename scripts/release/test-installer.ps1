# Exercise the packaged app on a fresh Windows runner (ADR-0082).
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Use an isolated GitHub Windows runner' }
$packages = @(Get-ChildItem target/release/bundle/nsis/*-setup.exe)
if ($packages.Count -ne 1) { throw 'Expected one NSIS installer' }
$dir = Join-Path $env:RUNNER_TEMP 'factorai-test'
$install = Start-Process -FilePath ($packages[0].FullName) -ArgumentList '/S', "/D=$dir" -PassThru -Wait
if ($install.ExitCode -ne 0) { throw "Installer failed with exit code $($install.ExitCode)" }

$server = Get-FileHash (Join-Path $dir 'factorai-server')
$expected = Get-FileHash apps/desktop/src-tauri/factorai-server
if ($server.Hash -ne $expected.Hash) { throw 'WSL server differs from the Linux build' }

# NSIS installs the Evergreen runtime when it is missing. Verify that
# the executable is present before waiting for a browser connection.
$runtimes = foreach ($root in @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LOCALAPPDATA)) {
    Get-ChildItem "$root\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe" -ErrorAction SilentlyContinue
}
if (-not $runtimes) { throw 'No WebView2 runtime found after installation' }
$runtimes | Select-Object FullName, @{ Name = 'Version'; Expression = { $_.VersionInfo.ProductVersion } }

# Give only this disposable instance a local debugging port and test profile.
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$listener.Start()
$port = $listener.LocalEndpoint.Port
$listener.Stop()
$profileEnv = @{
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-address=127.0.0.1 --remote-debugging-port=$port"
    WEBVIEW2_USER_DATA_FOLDER = Join-Path $env:RUNNER_TEMP 'webview-profile'
    CLAUDE_CONFIG_DIR = Join-Path $env:RUNNER_TEMP 'claude-test'
}
$stdout = Join-Path $env:RUNNER_TEMP 'factorai-out.log'
$stderr = Join-Path $env:RUNNER_TEMP 'factorai-error.log'
$app = Start-Process (Join-Path $dir 'factorai.exe') -PassThru -Environment $profileEnv `
    -RedirectStandardOutput $stdout -RedirectStandardError $stderr
try {
    Start-Sleep -Seconds 2
    if ($app.HasExited) { throw "factorai exited at startup with code $($app.ExitCode)" }
    node scripts/release/test-webview.mjs $port
    if ($LASTEXITCODE -ne 0) { throw 'Windows WebView2 smoke test failed' }
} catch {
    $app.Refresh()
    if ($app.HasExited) {
        Write-Host "Exited with code $($app.ExitCode)"
    } else {
        Write-Host "Title=$($app.MainWindowTitle) Responding=$($app.Responding)"
    }
    Get-Process msedgewebview2 -ErrorAction SilentlyContinue | Select-Object Id, ProcessName, MainWindowTitle
    Get-Content $stdout, $stderr -ErrorAction SilentlyContinue -Tail 100
    throw
} finally {
    if (-not $app.HasExited) {
        $null = $app.CloseMainWindow()
        if (-not $app.WaitForExit(10000)) { $app.Kill($true) }
    }
}
