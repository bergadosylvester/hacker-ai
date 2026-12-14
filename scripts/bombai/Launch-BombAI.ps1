[CmdletBinding()]
param(
    [switch]$NoBrowser,
    [switch]$NoDialog,
    [switch]$Restart,
    [switch]$Update,
    [switch]$Demo,
    [string]$RuntimeDirectory
)

$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$taskWeb = Join-Path $taskRoot 'web'
$taskRuntime = if ($RuntimeDirectory) { [System.IO.Path]::GetFullPath($RuntimeDirectory) } else { Join-Path $taskRoot '.bombai-runtime' }
[void](New-Item -ItemType Directory -Path $taskRuntime -Force)
$taskNodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
$taskNode = if ($taskNodeCommand) { $taskNodeCommand.Source } else { Join-Path $env:ProgramFiles 'nodejs\node.exe' }
$taskUrl = 'http://127.0.0.1:3187/function/blueprints'
$taskHealthUrl = 'http://127.0.0.1:3190/health'
$taskLog = Join-Path $taskRuntime 'bombai-launch.log'
$taskErrorLog = Join-Path $taskRuntime 'bombai-launch-error.log'
$taskModePath = Join-Path $taskRuntime 'bombai-launch-mode.txt'
$taskPidPath = Join-Path $taskRuntime 'bombai-launch.pid'
$taskMutex = New-Object System.Threading.Mutex($false, 'Local\BombAI.QuickLaunch')
$taskOwnsMutex = $false
. (Join-Path $PSScriptRoot 'Start-BombAIBackend.ps1')
$taskProgressForm = $null
$script:BombAIStartupProgress = $null
$taskStatusPath = Join-Path $taskRuntime 'bombai-launch-status.json'

function Test-BombAIReady {
    try {
        $taskHealth = Invoke-RestMethod -Uri $taskHealthUrl -TimeoutSec 2
        if (-not $taskHealth.ok -or $taskHealth.mode -ne 'live-public-html-css') { return $false }
        $taskPage = Invoke-WebRequest -Uri $taskUrl -UseBasicParsing -TimeoutSec 3
        return ($taskPage.StatusCode -eq 200 -and $taskPage.Content -match 'BombAI')
    } catch { return $false }
}

function Test-BombAIPort([int]$Port) {
    $taskSocket = New-Object System.Net.Sockets.TcpClient
    try {
        $taskConnect = $taskSocket.ConnectAsync('127.0.0.1', $Port)
        return ($taskConnect.Wait(500) -and $taskSocket.Connected)
    } catch { return $false }
    finally { $taskSocket.Dispose() }
}

try {
    Write-BombAIStartupLog -RuntimePath $taskRuntime -Message 'BombAI shortcut launch started.'
    if (-not (Test-Path -LiteralPath $taskNode)) { throw 'Node.js is required to launch BombAI. Install Node.js, then try the shortcut again.' }
    try { $taskOwnsMutex = $taskMutex.WaitOne(0) }
    catch [System.Threading.AbandonedMutexException] { $taskOwnsMutex = $true }
    if (-not $taskOwnsMutex) {
        Write-BombAIStartupLog -RuntimePath $taskRuntime -Message 'Another launch is already starting BombAI; this duplicate click will not queue another launch.'
        [PSCustomObject]@{ Ready = $false; Starting = $true; Url = $taskUrl }
        return
    }
    if ($Demo -and $Update) { throw 'Update requires the real backend. Run without -Demo.' }
    if (-not $NoDialog) {
        Add-Type -AssemblyName System.Windows.Forms
        $taskProgressForm = New-Object System.Windows.Forms.Form
        $taskProgressForm.Text = if ($Update) { 'Updating BombAI' } else { 'Starting BombAI' }
        $taskProgressForm.Width = 510
        $taskProgressForm.Height = 190
        $taskProgressForm.StartPosition = 'CenterScreen'
        $taskProgressForm.FormBorderStyle = 'FixedDialog'
        $taskProgressForm.MaximizeBox = $false
        $taskProgressLabel = New-Object System.Windows.Forms.Label
        $taskProgressLabel.SetBounds(18, 18, 460, 55)
        $taskProgressLabel.Text = 'Preparing BombAI services...'
        $taskProgressBar = New-Object System.Windows.Forms.ProgressBar
        $taskProgressBar.SetBounds(18, 80, 460, 20)
        $taskProgressBar.Style = 'Marquee'
        $taskProgressNote = New-Object System.Windows.Forms.Label
        $taskProgressNote.SetBounds(18, 110, 460, 35)
        $taskProgressNote.Text = if ($Update) { 'The backend build can take several minutes. Closing this window keeps the update running.' } else { 'Docker can take a few minutes after a reboot. Closing this window keeps startup running.' }
        $taskProgressForm.Controls.AddRange(@($taskProgressLabel, $taskProgressBar, $taskProgressNote))
        $taskProgressForm.Show()
        [System.Windows.Forms.Application]::DoEvents()
        $script:BombAIStartupProgress = { param($Message)
            if (-not $taskProgressForm.IsDisposed) {
                if ($Message) { $taskProgressLabel.Text = $Message }
                [System.Windows.Forms.Application]::DoEvents()
            }
        }.GetNewClosure()
    }
    @{ state = 'starting'; pid = $PID; updated_at = (Get-Date).ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath $taskStatusPath -Encoding UTF8

    $taskMode = if ($Demo) { 'demo' } else { 'backend' }
    if (-not $Demo) {
        Start-BombAIBackend -RepoPath $taskRoot -RuntimePath $taskRuntime -Update:$Update
    }
    Start-BombAILocalModel -RepoPath $taskRoot -RuntimePath $taskRuntime
    $env:NEXT_PUBLIC_MOCK = if ($taskMode -eq 'backend') { '0' } else { '1' }
    $env:AUTOPENTEST_API = 'http://127.0.0.1:8787'
    $taskReused = Test-BombAIReady
    $taskExistingMode = if (Test-Path -LiteralPath $taskModePath) { (Get-Content -LiteralPath $taskModePath -Raw).Trim() } else { $taskMode }
    $taskPartial = -not $taskReused -and ((Test-BombAIPort 3187) -or (Test-BombAIPort 3190))
    if (($taskReused -and ($Restart -or $Update -or $taskExistingMode -ne $taskMode)) -or $taskPartial) {
        Write-BombAIStartupLog -RuntimePath $taskRuntime -Message 'Restarting the recorded BombAI web processes.'
        Stop-BombAIWebLauncher -RuntimePath $taskRuntime -NodePath $taskNode
        $taskStopDeadline = [DateTime]::UtcNow.AddSeconds(15)
        while ((Test-BombAIPort 3187) -or (Test-BombAIPort 3190)) {
            if ([DateTime]::UtcNow -gt $taskStopDeadline) { throw 'The previous BombAI processes did not stop in time.' }
            if ($script:BombAIStartupProgress) { & $script:BombAIStartupProgress $null }
            Start-Sleep -Milliseconds 250
        }
        $taskReused = $false
    }
    if (-not $taskReused) {
        if ((Test-BombAIPort 3187) -or (Test-BombAIPort 3190)) {
            throw "BombAI is partly running, or another app is using port 3187 or 3190. Close the previous BombAI launcher and try again. Startup details: $taskErrorLog"
        }
        if (-not (Test-Path -LiteralPath (Join-Path $taskWeb 'node_modules\next\dist\bin\next'))) {
            throw 'BombAI dependencies are missing. Run npm ci in the project web folder first.'
        }
        if (-not (Test-Path -LiteralPath $taskNode)) { throw 'Node.js is required to launch BombAI.' }

        Write-BombAIStartupLog -RuntimePath $taskRuntime -Message 'Starting the web interface and public analyzer.'
        # These child processes use the signed-in user's normal network access.
        $env:BOMBAI_WEB_PORT = '3187'
        $env:BOMBAI_ANALYZER_PORT = '3190'
        $taskProcess = Start-Process -FilePath $taskNode -ArgumentList 'scripts/bombai-dev.mjs' -WorkingDirectory $taskWeb -WindowStyle Hidden -PassThru -RedirectStandardOutput $taskLog -RedirectStandardError $taskErrorLog
        Set-Content -LiteralPath $taskPidPath -Value $taskProcess.Id
        Set-Content -LiteralPath $taskModePath -Value $taskMode
        $taskDeadline = [DateTime]::UtcNow.AddSeconds(90)
        while (-not (Test-BombAIReady)) {
            $taskProcess.Refresh()
            if ($taskProcess.HasExited) { throw "BombAI could not start. Startup details: $taskErrorLog" }
            if ([DateTime]::UtcNow -gt $taskDeadline) { throw "BombAI did not become ready within 90 seconds. Startup details: $taskErrorLog" }
            if ($script:BombAIStartupProgress) { & $script:BombAIStartupProgress $null }
            Start-Sleep -Milliseconds 500
        }
    }
    Write-BombAIStartupLog -RuntimePath $taskRuntime -Message 'All BombAI services are ready. Opening the website.'
    @{ state = 'ready'; pid = $PID; mode = $taskMode; updated = [bool]$Update; url = $taskUrl; updated_at = (Get-Date).ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath $taskStatusPath -Encoding UTF8
    if ($taskProgressForm -and -not $taskProgressForm.IsDisposed) { $taskProgressForm.Close() }
    if (-not $NoBrowser) { Start-Process -FilePath $taskUrl }
    [PSCustomObject]@{ Ready = $true; ReusedExisting = $taskReused; Updated = [bool]$Update; Mode = $taskMode; Url = $taskUrl; EngineUrl = 'http://127.0.0.1:8787' }
} catch {
    $taskFailure = $_.Exception.Message
    @{ state = 'failed'; pid = $PID; error = $taskFailure; updated_at = (Get-Date).ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath $taskStatusPath -Encoding UTF8
    # An error dialog must not keep subsequent shortcut clicks locked out.
    if ($taskOwnsMutex) { $taskMutex.ReleaseMutex(); $taskOwnsMutex = $false }
    if ($taskProgressForm -and -not $taskProgressForm.IsDisposed) { $taskProgressForm.Close() }
    if (-not $NoDialog) {
        $taskShell = New-Object -ComObject WScript.Shell
        [void]$taskShell.Popup(('Launch failed at {0:t}. {1}' -f (Get-Date), $taskFailure), 20, 'BombAI could not launch', 16)
    }
    Write-Error -Message $taskFailure -ErrorAction Continue
    exit 1
} finally {
    $script:BombAIStartupProgress = $null
    if ($taskProgressForm) { $taskProgressForm.Dispose() }
    if ($taskOwnsMutex) { $taskMutex.ReleaseMutex() }
    $taskMutex.Dispose()
}
