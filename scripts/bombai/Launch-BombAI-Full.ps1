# One-click launcher: start the full BombAI Docker engine AND the Node web
# interface with the public-site analyzer, then open the website. Reuses the
# tested startup helpers in Start-BombAIBackend.ps1; loading that file never
# starts services on its own.
#
# The engine (Docker, port 8787) runs blueprint/pentest tasks; the Node UI
# (port 3187, collector 3190) runs the public-site analyzer, which the Go engine
# does not serve. This launcher brings up both and opens the analyzer-capable UI.
[CmdletBinding()]
param(
    [switch]$NoBrowser,
    [switch]$NoDialog,
    [string]$RuntimeDirectory
)

$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$taskWeb = Join-Path $taskRoot 'web'
$taskRuntime = if ($RuntimeDirectory) { [System.IO.Path]::GetFullPath($RuntimeDirectory) } else { Join-Path $taskRoot '.bombai-runtime' }
[void](New-Item -ItemType Directory -Path $taskRuntime -Force)
$taskNodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
$taskNode = if ($taskNodeCommand) { $taskNodeCommand.Source } else { Join-Path $env:ProgramFiles 'nodejs\node.exe' }
# The analyzer-capable UI. The engine admin UI stays available on port 8787.
$taskUrl = 'http://127.0.0.1:3187/function/blueprints'
$taskHealthUrl = 'http://127.0.0.1:3190/health'
$taskStatusPath = Join-Path $taskRuntime 'bombai-full-launch-status.json'
$taskWebLog = Join-Path $taskRuntime 'bombai-web.stdout.log'
$taskWebErr = Join-Path $taskRuntime 'bombai-web.stderr.log'
$taskWebPidPath = Join-Path $taskRuntime 'bombai-web.pid'
. (Join-Path $PSScriptRoot 'Start-BombAIBackend.ps1')

function Test-BombAIAnalyzerReady {
    try {
        $taskHealth = Invoke-RestMethod -Uri $taskHealthUrl -TimeoutSec 2
        if (-not $taskHealth.ok) { return $false }
        $taskPage = Invoke-WebRequest -Uri $taskUrl -UseBasicParsing -TimeoutSec 3
        return ($taskPage.StatusCode -eq 200 -and $taskPage.Content -match 'BombAI')
    } catch { return $false }
}

# One launch at a time: a second double-click opens the site if it is already up
# instead of racing a second startup.
$taskMutex = New-Object System.Threading.Mutex($false, 'Local\BombAI.FullLaunch')
$taskOwnsMutex = $false
$taskProgressForm = $null
$script:BombAIStartupProgress = $null

try {
    try { $taskOwnsMutex = $taskMutex.WaitOne(0) }
    catch [System.Threading.AbandonedMutexException] { $taskOwnsMutex = $true }
    if (-not $taskOwnsMutex) {
        $taskAlready = Test-BombAIAnalyzerReady
        if ($taskAlready -and -not $NoBrowser) { Start-Process -FilePath $taskUrl }
        Write-BombAIStartupLog -RuntimePath $taskRuntime -Message 'Another launch is already starting BombAI; this duplicate click did not start a second one.'
        [PSCustomObject]@{ Ready = $taskAlready; Starting = $true; Url = $taskUrl }
        return
    }

    if (-not $NoDialog) {
        Add-Type -AssemblyName System.Windows.Forms
        $taskProgressForm = New-Object System.Windows.Forms.Form
        $taskProgressForm.Text = 'Starting BombAI'
        $taskProgressForm.Width = 520
        $taskProgressForm.Height = 190
        $taskProgressForm.StartPosition = 'CenterScreen'
        $taskProgressForm.FormBorderStyle = 'FixedDialog'
        $taskProgressForm.MaximizeBox = $false
        $taskProgressLabel = New-Object System.Windows.Forms.Label
        $taskProgressLabel.SetBounds(18, 18, 470, 55)
        $taskProgressLabel.Text = 'Starting Docker, the BombAI engine and the analyzer...'
        $taskProgressBar = New-Object System.Windows.Forms.ProgressBar
        $taskProgressBar.SetBounds(18, 80, 470, 20)
        $taskProgressBar.Style = 'Marquee'
        $taskProgressNote = New-Object System.Windows.Forms.Label
        $taskProgressNote.SetBounds(18, 110, 470, 35)
        $taskProgressNote.Text = 'Docker can take a few minutes after a reboot. Closing this window keeps startup running.'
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

    # 1) Docker engine (port 8787): Docker Desktop start if needed, `docker compose
    #    ... up -d --wait` for the installed stack, model and health checks. Throws a
    #    descriptive error (pointing at docs/bombai/deployment.md) if a prerequisite
    #    is missing.
    Start-BombAIBackend -RepoPath $taskRoot -RuntimePath $taskRuntime

    # 2) Node web interface + public analyzer (ports 3187/3190). The analyzer is a
    #    Node service the Go engine does not serve, so it runs alongside the engine.
    if (-not (Test-BombAIAnalyzerReady)) {
        if (-not (Test-Path -LiteralPath (Join-Path $taskWeb 'node_modules\next\dist\bin\next'))) {
            throw 'BombAI web dependencies are missing. Run `npm ci` in the project web folder first.'
        }
        if (-not (Test-Path -LiteralPath $taskNode)) { throw 'Node.js is required for the public analyzer.' }
        Write-BombAIStartupLog -RuntimePath $taskRuntime -Message 'Starting the web interface and public analyzer.'
        $env:BOMBAI_WEB_PORT = '3187'
        $env:BOMBAI_ANALYZER_PORT = '3190'
        $env:NEXT_PUBLIC_MOCK = '0'
        $env:AUTOPENTEST_API = 'http://127.0.0.1:8787'
        $taskWebProcess = Start-Process -FilePath $taskNode -ArgumentList 'scripts/bombai-dev.mjs' -WorkingDirectory $taskWeb -WindowStyle Hidden -PassThru -RedirectStandardOutput $taskWebLog -RedirectStandardError $taskWebErr
        Set-Content -LiteralPath $taskWebPidPath -Value $taskWebProcess.Id
        $taskWebDeadline = [DateTime]::UtcNow.AddSeconds(90)
        while (-not (Test-BombAIAnalyzerReady)) {
            $taskWebProcess.Refresh()
            if ($taskWebProcess.HasExited) { throw "The BombAI web interface could not start. Details: $taskWebErr" }
            if ([DateTime]::UtcNow -gt $taskWebDeadline) { throw "The BombAI web interface did not become ready within 90 seconds. Details: $taskWebErr" }
            if ($script:BombAIStartupProgress) { & $script:BombAIStartupProgress 'Starting the public analyzer...' }
            Start-Sleep -Milliseconds 500
        }
    }

    Write-BombAIStartupLog -RuntimePath $taskRuntime -Message 'BombAI engine and analyzer are ready. Opening the website.'
    @{ state = 'ready'; pid = $PID; url = $taskUrl; updated_at = (Get-Date).ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath $taskStatusPath -Encoding UTF8
    if ($taskProgressForm -and -not $taskProgressForm.IsDisposed) { $taskProgressForm.Close() }
    if (-not $NoBrowser) { Start-Process -FilePath $taskUrl }
    [PSCustomObject]@{ Ready = $true; Url = $taskUrl; EngineUrl = 'http://127.0.0.1:8787' }
} catch {
    $taskFailure = $_.Exception.Message
    @{ state = 'failed'; pid = $PID; error = $taskFailure; updated_at = (Get-Date).ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath $taskStatusPath -Encoding UTF8
    # Release before the dialog so a later click is not locked out by this failure.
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
