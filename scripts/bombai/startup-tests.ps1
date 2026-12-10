[CmdletBinding()]
param([switch]$SkipDesktopProcessChecks)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Start-BombAIBackend.ps1')
$taskNativeDocker = ${function:Invoke-BombAIDocker}
$taskRepo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$taskTestRoot = [IO.Path]::GetFullPath((Join-Path $taskRepo '.bombai-runtime'))
$taskFixture = Join-Path $taskTestRoot ('startup test ' + [Guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $taskFixture -Force)
foreach ($taskFile in @('.env', 'docker-compose.yml', 'docker-compose.desktop.yml', 'docker-compose.ollama.yml', 'docker-compose.bombai-local.yml')) { Set-Content -LiteralPath (Join-Path $taskFixture $taskFile) -Value '' }

function Assert-Startup($Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
function Reset-StartupScenario {
    $script:Health = New-Object 'System.Collections.Generic.Queue[bool]'
    $script:Engine = New-Object 'System.Collections.Generic.Queue[bool]'
    $script:Calls = New-Object 'System.Collections.Generic.List[object]'
    $script:DesktopStarts = 0
    $script:ComposeExit = 0
    $script:ModelStates = New-Object 'System.Collections.Generic.Queue[object]'
    $script:ModelStarts = 0
}
function Test-BombAIBackendReady { if ($script:Health.Count) { return $script:Health.Dequeue() }; return $false }
function Test-BombAIDockerReady { param($DockerPath, $RepoPath, $RuntimePath); if ($script:Engine.Count) { return $script:Engine.Dequeue() }; return $false }
function Start-BombAIDesktop { $script:DesktopStarts++ }
function Invoke-BombAIDocker {
    param($DockerPath, $RepoPath, $RuntimePath, [string[]]$CommandArgs, $TimeoutSeconds)
    $script:Calls.Add(@($CommandArgs))
    return [PSCustomObject]@{ ExitCode = $script:ComposeExit; TimedOut = $false }
}
function Wait-BombAIStartup {
    param([scriptblock]$Ready, $TimeoutSeconds, $Failure)
    if (-not (& $Ready)) { throw $Failure }
}
function Get-BombAILocalModels { if ($script:ModelStates.Count) { return $script:ModelStates.Dequeue() }; return $null }
function Start-BombAIModelServer { param($OllamaPath, $RuntimePath); $script:ModelStarts++ }
function Get-BombAIOllamaPath { return (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') }
try {
    $taskWindowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    foreach ($taskExpectedExit in @(0, 37)) {
        $taskResult = & $taskNativeDocker -DockerPath $taskWindowsPowerShell -RepoPath $taskFixture -RuntimePath $taskFixture -CommandArgs @('-NoProfile', '-Command', 'exit', "$taskExpectedExit") -TimeoutSeconds 10
        Assert-Startup ($null -ne $taskResult.ExitCode -and $taskResult.ExitCode -eq $taskExpectedExit) 'Native exit codes must survive Windows PowerShell 5.1 process waiting.'
    }
    Write-Output 'PASS: real native success and failure exit codes on Windows PowerShell'
    $taskTimeout = & $taskNativeDocker -DockerPath $taskWindowsPowerShell -RepoPath $taskFixture -RuntimePath $taskFixture -CommandArgs @('-NoProfile', '-Command', 'Start-Sleep', '-Seconds', '10') -TimeoutSeconds 1
    Assert-Startup ($taskTimeout.TimedOut -and $taskTimeout.ExitCode -ne 0) 'Hung commands must time out instead of blocking startup indefinitely.'
    Write-Output 'PASS: native command timeout'

    $taskGuardPid = Join-Path $taskFixture 'bombai-launch.pid'
    Set-Content -LiteralPath $taskGuardPid -Value $PID
    $taskGuardFailed = $false
    try { Stop-BombAIWebLauncher -RuntimePath $taskFixture -NodePath (Join-Path $env:ProgramFiles 'nodejs\node.exe') } catch { $taskGuardFailed = $_.Exception.Message -match 'No unrelated process was stopped' }
    Assert-Startup $taskGuardFailed 'Process cleanup must reject a PID belonging to another application.'
    Write-Output 'PASS: web restart rejects unrelated process IDs'

    if (-not $SkipDesktopProcessChecks) {
    $taskNode = Join-Path $env:ProgramFiles 'nodejs\node.exe'
    $taskTreeScript = Join-Path $taskFixture 'process-tree.cjs'
    @'
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const child = spawn(process.execPath, [path.join(__dirname,'process-child.cjs')], {windowsHide:true,stdio:'ignore'});
fs.writeFileSync(path.join(__dirname,'child.pid'), String(child.pid));
setInterval(()=>{if(fs.existsSync(path.join(__dirname,'stop.fixture'))) {child.kill();process.exit();}},100);
'@ | Set-Content -LiteralPath $taskTreeScript -Encoding ASCII
    "const fs=require('node:fs'),path=require('node:path');setInterval(()=>{if(fs.existsSync(path.join(__dirname,'stop.fixture')))process.exit();},100);" | Set-Content -LiteralPath (Join-Path $taskFixture 'process-child.cjs') -Encoding ASCII
    $taskTree = Start-Process -FilePath $taskNode -ArgumentList ('"' + $taskTreeScript + '"') -WindowStyle Hidden -PassThru
    try {
        Set-Content -LiteralPath $taskGuardPid -Value $taskTree.Id
        $taskTreeDeadline = [DateTime]::UtcNow.AddSeconds(5)
        while (-not (Test-Path -LiteralPath (Join-Path $taskFixture 'child.pid'))) { if ([DateTime]::UtcNow -gt $taskTreeDeadline) { throw 'Process-tree fixture did not start.' }; Start-Sleep -Milliseconds 100 }
        $taskChildId = [int](Get-Content -LiteralPath (Join-Path $taskFixture 'child.pid'))
        Stop-BombAIWebLauncher -RuntimePath $taskFixture -NodePath $taskNode
        Assert-Startup ($taskTree.WaitForExit(5000)) 'The verified launcher did not stop.'
        Assert-Startup (-not (Get-Process -Id $taskChildId -ErrorAction SilentlyContinue)) 'A child web process was orphaned.'
        Write-Output 'PASS: verified Node launcher and its child tree both stop'
    } finally {
        Set-Content -LiteralPath (Join-Path $taskFixture 'stop.fixture') -Value 'stop'
        if (-not $taskTree.WaitForExit(5000)) { $taskTree.Kill(); $taskTree.WaitForExit() }
        $taskTree.Dispose()
    }
    } else { Write-Output 'SKIP: real process-tree termination requires a normal desktop account; other checks still run.' }

    $taskLaunchMutex = New-Object System.Threading.Mutex($false, 'Local\BombAI.QuickLaunch')
    $taskOwnsLaunchMutex = $false
    try {
        try { $taskOwnsLaunchMutex = $taskLaunchMutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $taskOwnsLaunchMutex = $true }
        $taskLaunchCode = "& '" + (Join-Path $PSScriptRoot 'Launch-BombAI.ps1').Replace("'", "''") + "' -NoBrowser -NoDialog -RuntimeDirectory '" + $taskFixture.Replace("'", "''") + "' | ConvertTo-Json -Compress"
        $taskEncoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($taskLaunchCode))
        $taskDuplicate = & $taskNativeDocker -DockerPath $taskWindowsPowerShell -RepoPath $taskRepo -RuntimePath $taskFixture -CommandArgs @('-NoProfile', '-EncodedCommand', $taskEncoded) -TimeoutSeconds 10
        $taskDuplicateStatus = Get-Content -LiteralPath (Join-Path $taskFixture 'bombai-docker.stdout.log') -Raw | ConvertFrom-Json
        Assert-Startup ($taskDuplicate.ExitCode -eq 0 -and $taskDuplicateStatus.Starting -and -not $taskDuplicateStatus.Ready) 'A duplicate click must exit promptly without another launch or Docker command.'
        Write-Output 'PASS: duplicate shortcut click exits promptly while another launch owns the lock'
    } finally { if ($taskOwnsLaunchMutex) { $taskLaunchMutex.ReleaseMutex() }; $taskLaunchMutex.Dispose() }

    & (Join-Path $PSScriptRoot 'Install-Shortcut.ps1') -DesktopDirectory $taskFixture | Out-Null
    $taskTestShell = New-Object -ComObject WScript.Shell
    $taskTestLink = $taskTestShell.CreateShortcut((Join-Path $taskFixture 'BombAI.lnk'))
    Assert-Startup ($taskTestLink.Arguments -match 'Launch-BombAI.ps1' -and $taskTestLink.Arguments -match '-WindowStyle Hidden') 'The portable shortcut must target the real launcher.'
    Write-Output 'PASS: portable shortcut installation and target verification'

    Reset-StartupScenario
    $script:Health.Enqueue($true)
    $script:Engine.Enqueue($true)
    Start-BombAIBackend -RepoPath $taskFixture -RuntimePath $taskFixture
    Assert-Startup ($script:Calls.Count -eq 2 -and $script:DesktopStarts -eq 0) 'Even a healthy backend must ensure all containers and the task model are ready.'
    Write-Output 'PASS: ensure dependencies even when the backend is already healthy'

    Reset-StartupScenario
    $script:Health.Enqueue($true)
    $script:Engine.Enqueue($true)
    Start-BombAIBackend -RepoPath $taskFixture -RuntimePath $taskFixture
    $taskArgs = $script:Calls[0]
    Assert-Startup ($script:Calls.Count -eq 2 -and $script:DesktopStarts -eq 0) 'Ready Docker should ensure the stack and verify its model.'
    Assert-Startup (($taskArgs -join ' ') -match '--project-name bombai') 'Wrong Compose project.'
    foreach ($taskFlag in @('--no-build', '--no-recreate', '--wait')) { Assert-Startup ($taskArgs -contains $taskFlag) "Missing startup control: $taskFlag" }
    Assert-Startup (($taskArgs -join ' ') -match '--pull never') 'Startup must not download images.'
    Assert-Startup (-not ($taskArgs -contains 'down') -and -not ($taskArgs -contains '--remove-orphans')) 'Startup must preserve existing data and unrelated containers.'
    Write-Output 'PASS: start stopped containers without builds, downloads or volume deletion'

    Reset-StartupScenario
    $script:Health.Enqueue($true)
    $script:Engine.Enqueue($false); $script:Engine.Enqueue($true)
    Start-BombAIBackend -RepoPath $taskFixture -RuntimePath $taskFixture
    Assert-Startup ($script:DesktopStarts -eq 1 -and $script:Calls.Count -eq 2) 'Docker Desktop must start before Compose.'
    Write-Output 'PASS: start Docker Desktop before the backend'

    Reset-StartupScenario
    $script:Health.Enqueue($false); $script:Engine.Enqueue($false); $script:Engine.Enqueue($false)
    $taskFailed = $false
    try { Start-BombAIBackend -RepoPath $taskFixture -RuntimePath $taskFixture } catch { $taskFailed = $_.Exception.Message -match 'Docker Desktop did not become ready' }
    Assert-Startup ($taskFailed -and $script:Calls.Count -eq 0) 'Engine failure must stop before Compose.'
    Write-Output 'PASS: engine failure does not launch the website prematurely'

    Reset-StartupScenario
    $script:Health.Enqueue($false); $script:Engine.Enqueue($true); $script:ComposeExit = 1
    $taskFailed = $false
    try { Start-BombAIBackend -RepoPath $taskFixture -RuntimePath $taskFixture } catch { $taskFailed = $_.Exception.Message -match 'containers could not start' }
    Assert-Startup $taskFailed 'Compose failure must remain a visible error.'
    Write-Output 'PASS: failed container startup is reported'

    Reset-StartupScenario
    $script:Health.Enqueue($false); $script:Health.Enqueue($false); $script:Engine.Enqueue($true)
    $taskFailed = $false
    try { Start-BombAIBackend -RepoPath $taskFixture -RuntimePath $taskFixture } catch { $taskFailed = $_.Exception.Message -match 'backend is not responding' }
    Assert-Startup $taskFailed 'An unhealthy API must block browser launch.'
    Write-Output 'PASS: backend readiness is required after container startup'

    Reset-StartupScenario
    $script:ModelStates.Enqueue([PSCustomObject]@{ models = @([PSCustomObject]@{ name = 'bombai-whiterabbitneo-v3-7b:tools' }) })
    Start-BombAILocalModel -RepoPath $taskFixture -RuntimePath $taskFixture
    Assert-Startup ($script:ModelStarts -eq 0) 'A ready native model server must not be duplicated.'
    Write-Output 'PASS: reuse a healthy native Ollama service'

    Reset-StartupScenario
    $taskModelState = [PSCustomObject]@{ models = @([PSCustomObject]@{ name = 'bombai-whiterabbitneo-v3-7b:tools' }) }
    $script:ModelStates.Enqueue($null); $script:ModelStates.Enqueue($taskModelState); $script:ModelStates.Enqueue($taskModelState)
    Start-BombAILocalModel -RepoPath $taskFixture -RuntimePath $taskFixture
    Assert-Startup ($script:ModelStarts -eq 1) 'A stopped native Ollama service must start automatically.'
    Write-Output 'PASS: start a stopped native Ollama service'

    Reset-StartupScenario
    $script:ModelStates.Enqueue([PSCustomObject]@{ models = @() })
    $taskFailed = $false
    try { Start-BombAILocalModel -RepoPath $taskFixture -RuntimePath $taskFixture } catch { $taskFailed = $_.Exception.Message -match 'model is missing' }
    Assert-Startup $taskFailed 'A running server without the required model must not be reported ready.'
    Write-Output 'PASS: missing model is reported without an implicit download'
} finally {
    $taskResolved = [IO.Path]::GetFullPath($taskFixture)
    if (-not $taskResolved.StartsWith($taskTestRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Test cleanup path escaped the runtime folder.' }
    Remove-Item -LiteralPath $taskResolved -Recurse -Force
}
exit 0
