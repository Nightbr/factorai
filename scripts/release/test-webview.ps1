# Installed Windows smoke test for ADR-0082. Run under Windows PowerShell 5.1.
# The caller owns the instance and closes it. Never select or start a distro.
param(
    [Parameter(Mandatory = $true)][int]$AppId,
    [string]$Screenshot = $(if ($env:RUNNER_TEMP) { Join-Path $env:RUNNER_TEMP 'windows.png' })
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName WindowsBase, UIAutomationTypes, UIAutomationClient, System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FactoraiWindow {
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int x, y; }
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int left, top, right, bottom; }
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect rect);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point pt);
    [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr child);
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h, ref Point pt);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr wp, IntPtr lp);

    // Radix opens on pointer-down. An accessibility Invoke can deliver click
    // alone. Post only to the WebView child, without moving the system cursor.
    public static bool Press(IntPtr root, int x, int y) {
        var pt = new Point { x = x, y = y };
        IntPtr child = WindowFromPoint(pt);
        if (!IsChild(root, child) || !ScreenToClient(child, ref pt)) return false;
        IntPtr pos = new IntPtr((pt.y << 16) | (pt.x & 65535));
        return PostMessage(child, 0x0201, new IntPtr(1), pos)
            && PostMessage(child, 0x0202, IntPtr.Zero, pos);
    }
}
'@
$null = [FactoraiWindow]::SetProcessDPIAware()
$process = Get-Process -Id $AppId
if ($process.ProcessName -ne 'factorai') { throw 'Expected an installed factorai process' }

function Get-FactoraiWindow {
    $process.Refresh()
    if ($process.HasExited) { throw 'factorai exited before the Windows menu check completed' }
    $handle = $process.MainWindowHandle
    if ($handle -eq [IntPtr]::Zero) { return }
    $window = [Windows.Automation.AutomationElement]::FromHandle($handle)
    if ($window.Current.ProcessId -ne $AppId) { throw 'The target window changed owners' }
    return $window
}

function Find-FactoraiLabel($Window, [string]$Label) {
    $condition = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::NameProperty, $Label,
        [Windows.Automation.PropertyConditionFlags]::IgnoreCase)
    return $Window.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
}

function Save-FactoraiWindow {
    $window = Get-FactoraiWindow
    if (!$window -or !$Screenshot) { return }
    $rect = [FactoraiWindow+Rect]::new()
    $handle = $process.MainWindowHandle
    if (![FactoraiWindow]::GetWindowRect($handle, [ref]$rect)) { throw 'Cannot get window size' }
    $image = [Drawing.Bitmap]::new(($rect.right - $rect.left), ($rect.bottom - $rect.top))
    try {
        $graphics = [Drawing.Graphics]::FromImage($image)
        try {
            $dc = $graphics.GetHdc()
            try {
                if (![FactoraiWindow]::PrintWindow($handle, $dc, 2)) { throw 'PrintWindow failed' }
            } finally { $graphics.ReleaseHdc($dc) }
        } finally { $graphics.Dispose() }
        $image.Save($Screenshot, [Drawing.Imaging.ImageFormat]::Png)
        Write-Host "Window capture saved to $Screenshot"
    } finally { $image.Dispose() }
}

try {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $button = $null
    while ($timer.Elapsed.TotalSeconds -lt 35) {
        $window = Get-FactoraiWindow
        if ($window) {
            $button = Find-FactoraiLabel $window 'Windows'
            if ($button -and $button.Current.IsEnabled -and !$button.Current.IsOffscreen) { break }
        }
        Start-Sleep -Milliseconds 300
    }
    if (!$button -or !$button.Current.IsEnabled -or $button.Current.IsOffscreen) {
        throw 'The installed app did not expose its Windows host selector to UI Automation'
    }

    $provider = $null
    try {
        if ($button.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$provider)) {
            $provider.Expand()
        } elseif ($button.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$provider)) {
            $provider.Invoke()
        }
    } catch { Write-Host "Accessibility action was unavailable. $($_.Exception.Message)" }

    $timer.Restart()
    $pressed = $false
    $opened = $false
    $items = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ControlTypeProperty,
        [Windows.Automation.ControlType]::MenuItem)
    while ($timer.Elapsed.TotalSeconds -lt 18) {
        Start-Sleep -Milliseconds 300
        $window = Get-FactoraiWindow
        if (!$window) { continue }
        if (Find-FactoraiLabel $window 'New WSL window') {
            $opened = $true
            $results = $window.FindAll([Windows.Automation.TreeScope]::Descendants, $items)
            foreach ($item in $results) {
                $name = $item.Current.Name
                if ($name -and $name -notlike 'Looking for distributions*' -and !$item.Current.IsOffscreen) {
                    Write-Host "Verified Windows host menu and completed WSL discovery ($name)"
                    return
                }
            }
        } elseif (!$pressed -and !$opened -and $timer.Elapsed.TotalSeconds -gt 2) {
            $button = Find-FactoraiLabel $window 'Windows'
            if (!$button -or $button.Current.IsOffscreen) { continue }
            $bounds = $button.Current.BoundingRectangle
            $pressed = [FactoraiWindow]::Press($process.MainWindowHandle,
                [int]($bounds.Left + $bounds.Width / 2), [int]($bounds.Top + $bounds.Height / 2))
        }
    }
    if ($opened) { throw 'The WSL menu opened but discovery did not return any result or empty state' }
    throw 'The Windows host selector did not open the New WSL window menu'
} finally {
    try { Save-FactoraiWindow } catch { Write-Warning "Window capture unavailable. $($_.Exception.Message)" }
}
