[CmdletBinding()]
param([string]$ReportPath)
$ErrorActionPreference = 'Stop'
$taskRepo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$taskRuntime = Join-Path $taskRepo '.bombai-runtime'
$null = New-Item -ItemType Directory -Path $taskRuntime -Force
if (-not $ReportPath) { $ReportPath = Join-Path $taskRuntime 'bombai-sandbox-repair.json' }
$taskReport = [ordered]@{ completed = $false; runner_authenticated = $false; containers_recreated = $false; backend_healthy = $false }
$taskMutex = New-Object System.Threading.Mutex($false, 'Local\BombAI.QuickLaunch')
$taskLocked = $false
try {
    try { $taskLocked = $taskMutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $taskLocked = $true }
    if (-not $taskLocked) { throw 'Another BombAI launcher is running. Wait for it to finish before repairing the runner.' }
    if (-not (Test-Path -LiteralPath (Join-Path $taskRepo '.env'))) { throw 'The deployment .env file is missing.' }
    . (Join-Path $PSScriptRoot 'Start-BombAIBackend.ps1')
    $taskDocker = Join-Path $env:ProgramFiles 'Docker\Docker\resources\bin\docker.exe'
    if (-not (Test-BombAIDockerReady -DockerPath $taskDocker -RepoPath $taskRepo -RuntimePath $taskRuntime)) { throw 'Docker is not accessible. Run this repair from your normal Windows account with Docker Desktop running.' }
    Write-Host 'Checking the sandbox runner connection...'
    $taskRepair = Repair-BombAIRunnerConnection -DockerPath $taskDocker -RepoPath $taskRepo -RuntimePath $taskRuntime
    $taskReport.runner_authenticated = $taskRepair.Authenticated
    $taskReport.containers_recreated = $taskRepair.Recreated
    Wait-BombAIStartup -Ready { Test-BombAIBackendReady } -TimeoutSeconds 45 -Failure 'The runner authenticated, but the backend API did not become healthy.'
    $taskReport.backend_healthy = $true
    $taskReport.completed = $true
    Write-Host 'Runner authentication and backend health passed. Retry the task in BombAI.'
} catch {
    $taskReport.error = $_.Exception.Message
    Write-Host ('Repair failed: ' + $_.Exception.Message) -ForegroundColor Red
} finally {
    $taskReport.updated_at = (Get-Date).ToString('o')
    $taskReport | ConvertTo-Json | Set-Content -LiteralPath $ReportPath -Encoding UTF8
    if ($taskLocked) { $taskMutex.ReleaseMutex() }
    $taskMutex.Dispose()
}
if (-not $taskReport.completed) { exit 1 }
