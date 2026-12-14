# Integration check for a local development deployment. Stops only BombAI's
# services, then runs the real launcher to restore them and open the browser.
[CmdletBinding()]
param([string]$RuntimeDirectory, [switch]$StopLocalModel, [switch]$BuildWeb)
$ErrorActionPreference = 'Stop'
$taskRepo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$taskRuntime = if ($RuntimeDirectory) { [IO.Path]::GetFullPath($RuntimeDirectory) } else { Join-Path $taskRepo '.bombai-runtime' }
[void](New-Item -ItemType Directory -Path $taskRuntime -Force)
. (Join-Path $PSScriptRoot 'Start-BombAIBackend.ps1')
$taskMutex = New-Object System.Threading.Mutex($false, 'Local\BombAI.QuickLaunch')
$taskOwnsMutex = $false
$taskReport = [ordered]@{ passed = $false; started_at = (Get-Date).ToString('o'); stopped = @{} }
$taskReportPath = Join-Path $taskRuntime 'bombai-cold-start-test.json'
$taskDocker = Join-Path $env:ProgramFiles 'Docker\Docker\resources\bin\docker.exe'
$taskNodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
$taskNode = if ($taskNodeCommand) { $taskNodeCommand.Source } else { Join-Path $env:ProgramFiles 'nodejs\node.exe' }
$taskCompose = @('compose', '--project-name', 'bombai', '-f', 'docker-compose.yml', '-f', 'docker-compose.desktop.yml', '-f', 'docker-compose.ollama.yml', '-f', 'docker-compose.bombai-local.yml')
function Test-ColdPort([int]$Port) {
    $taskClient = New-Object Net.Sockets.TcpClient
    try { return $taskClient.ConnectAsync('127.0.0.1', $Port).Wait(500) -and $taskClient.Connected } catch { return $false } finally { $taskClient.Dispose() }
}
try {
    try { $taskOwnsMutex = $taskMutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $taskOwnsMutex = $true }
    if (-not $taskOwnsMutex) { throw 'Another launch is active; wait until it completes before running the cold-start test.' }
    if (-not (Test-BombAIDockerReady -DockerPath $taskDocker -RepoPath $taskRepo -RuntimePath $taskRuntime)) { throw 'Run this test as the Windows user with normal Docker Desktop access.' }
    $taskReport.baseline_backend = Test-BombAIBackendReady
    $taskStop = Invoke-BombAIDocker -DockerPath $taskDocker -RepoPath $taskRepo -RuntimePath $taskRuntime -CommandArgs ($taskCompose + @('stop', 'artex', 'artex-runner', 'postgres', 'ollama')) -TimeoutSeconds 90
    if ($taskStop.ExitCode -ne 0) { throw 'Could not stop the development containers for the test.' }
    if ((Test-Path -LiteralPath (Join-Path $taskRuntime 'bombai-launch.pid')) -or (Test-Path -LiteralPath (Join-Path $taskRuntime 'bombai-web.pid'))) {
        $taskNodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
        $taskNode = if ($taskNodeCommand) { $taskNodeCommand.Source } else { Join-Path $env:ProgramFiles 'nodejs\node.exe' }
        Stop-BombAIWebLauncher -RuntimePath $taskRuntime -NodePath $taskNode
    }
    Wait-BombAIStartup -Ready { -not (Test-ColdPort 3187) -and -not (Test-ColdPort 3190) } -TimeoutSeconds 20 -Failure 'The BombAI web processes did not stop.'
    $taskReport.stopped.backend = -not (Test-ColdPort 8787)
    $taskReport.stopped.web = -not (Test-ColdPort 3187)
    $taskReport.stopped.analyzer = -not (Test-ColdPort 3190)
    if ($BuildWeb) {
        $taskReport.state = 'building-web'
        $taskReport | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $taskReportPath -Encoding UTF8
        $taskPreviousExport = $env:NEXT_EXPORT
        $taskPreviousMock = $env:NEXT_PUBLIC_MOCK
        try {
            $env:NEXT_EXPORT = '1'
            $env:NEXT_PUBLIC_MOCK = '0'
            $taskBuild = Invoke-BombAIDocker -DockerPath $taskNode -RepoPath (Join-Path $taskRepo 'web') -RuntimePath $taskRuntime -CommandArgs @('node_modules/next/dist/bin/next', 'build') -TimeoutSeconds 240
            Copy-Item -LiteralPath (Join-Path $taskRuntime 'bombai-docker.stdout.log') -Destination (Join-Path $taskRuntime 'bombai-build.stdout.log') -Force
            Copy-Item -LiteralPath (Join-Path $taskRuntime 'bombai-docker.stderr.log') -Destination (Join-Path $taskRuntime 'bombai-build.stderr.log') -Force
            if ($taskBuild.ExitCode -ne 0) { throw 'The production web build failed. See bombai-build.stderr.log.' }
            $taskReport.web_build = 'passed'
        } finally { $env:NEXT_EXPORT = $taskPreviousExport; $env:NEXT_PUBLIC_MOCK = $taskPreviousMock }
    }
    if ($StopLocalModel) {
        $taskOllamaPath = Get-BombAIOllamaPath
        $taskListeners = @(Get-NetTCPConnection -State Listen -LocalPort 11434 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
        foreach ($taskListenerId in $taskListeners) {
            $taskOllamaProcess = Get-Process -Id $taskListenerId -ErrorAction Stop
            if ($taskOllamaProcess.ProcessName -ne 'ollama' -or $taskOllamaProcess.Path -ne $taskOllamaPath) { throw 'Port 11434 is owned by another application; it was not stopped.' }
            Stop-Process -Id $taskListenerId -Force
        }
        Wait-BombAIStartup -Ready { -not (Test-ColdPort 11434) } -TimeoutSeconds 10 -Failure 'The local model service did not stop.'
        $taskReport.stopped.local_model = $true
    }
    if (-not $taskReport.stopped.backend -or -not $taskReport.stopped.web -or -not $taskReport.stopped.analyzer) { throw 'Services were not fully stopped; the test would not establish cold startup.' }
    $taskReport.state = 'services-stopped'
    $taskReport | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $taskReportPath -Encoding UTF8
    # Mutex ownership is re-entrant on this thread; the real launcher still
    # guards other clicks, while this test retains its outer ownership.
    & (Join-Path $PSScriptRoot 'Launch-BombAI.ps1') -RuntimeDirectory $taskRuntime
    if ($LASTEXITCODE -ne 0) { throw 'The real desktop launcher failed.' }
    $taskStatus = Get-Content -LiteralPath (Join-Path $taskRuntime 'bombai-launch-status.json') -Raw | ConvertFrom-Json
    if ($taskStatus.state -ne 'ready') { throw 'The launcher did not report all services ready.' }
    $taskReport.restored = @{}
    foreach ($taskPort in @(8787, 3190, 3187, 11434)) {
        $taskReport.restored["$taskPort"] = Test-ColdPort $taskPort
        if (-not $taskReport.restored["$taskPort"]) { throw "Service on port $taskPort did not restart." }
    }
    $taskReport.passed = $true
    $taskReport.state = 'passed'
    $taskReport.launcher = $taskStatus
} catch {
    $taskReport.error = $_.Exception.Message
    $taskReport.state = 'failed'
    # Restore the development application even if an assertion failed.
    if ($taskOwnsMutex) { & (Join-Path $PSScriptRoot 'Launch-BombAI.ps1') -RuntimeDirectory $taskRuntime -NoBrowser -NoDialog }
} finally {
    $taskReport.finished_at = (Get-Date).ToString('o')
    $taskReport | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $taskReportPath -Encoding UTF8
    if ($taskOwnsMutex) { $taskMutex.ReleaseMutex() }
    $taskMutex.Dispose()
}
if (-not $taskReport.passed) { Write-Error $taskReport.error -ErrorAction Continue; exit 1 }
Write-Output "Cold-start test passed. Report: $taskReportPath"
exit 0
