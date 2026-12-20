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
$app = Start-Process (Join-Path $dir 'factorai.exe') -PassThru -Environment $profileEnv
try {
    node scripts/release/test-webview.mjs $port
    if ($LASTEXITCODE -ne 0) { throw 'Windows WebView2 smoke test failed' }
} finally {
    if (-not $app.HasExited) {
        $null = $app.CloseMainWindow()
        if (-not $app.WaitForExit(10000)) { $app.Kill($true) }
    }
}
