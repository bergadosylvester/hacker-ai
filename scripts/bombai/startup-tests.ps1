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
    $script:ComposeExits = New-Object 'System.Collections.Generic.Queue[int]'
    $script:ComposeTimedOut = $false
    $script:BuildLogs = @()
    $script:InputPaths = @()
    $script:ModelStates = New-Object 'System.Collections.Generic.Queue[object]'
    $script:ModelStarts = 0
}
function Test-BombAIBackendReady { if ($script:Health.Count) { return $script:Health.Dequeue() }; return $false }
function Test-BombAIDockerReady { param($DockerPath, $RepoPath, $RuntimePath); if ($script:Engine.Count) { return $script:Engine.Dequeue() }; return $false }
function Start-BombAIDesktop { $script:DesktopStarts++ }
function Invoke-BombAIDocker {
    param($DockerPath, $RepoPath, $RuntimePath, [string[]]$CommandArgs, $TimeoutSeconds, $LogPrefix, $InputPath)
    $script:Calls.Add(@($CommandArgs))
    if ($LogPrefix) { $script:BuildLogs += $LogPrefix }
    if ($InputPath) { $script:InputPaths += $InputPath }
    $taskExit = if ($script:ComposeExits.Count) { $script:ComposeExits.Dequeue() } else { $script:ComposeExit }
    return [PSCustomObject]@{ ExitCode = $taskExit; TimedOut = $script:ComposeTimedOut }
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
    $taskInputPath = Join-Path $taskFixture 'runner-input.fixture'
    Set-Content -LiteralPath $taskInputPath -Value 'runner-input-fixture' -Encoding ASCII
    $taskReadInput = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes('Write-Output ([Console]::In.ReadToEnd())'))
    $taskInputResult = & $taskNativeDocker -DockerPath $taskWindowsPowerShell -RepoPath $taskFixture -RuntimePath $taskFixture -CommandArgs @('-NoProfile', '-EncodedCommand', $taskReadInput) -InputPath $taskInputPath -TimeoutSeconds 10
    Assert-Startup ($taskInputResult.ExitCode -eq 0 -and (Get-Content -LiteralPath (Join-Path $taskFixture 'bombai-docker.stdout.log') -Raw) -match 'runner-input-fixture') 'Native stdin must reach the container shell without command-line interpolation.'
    Write-Output 'PASS: native stdin forwarding preserves the fixed runner probe'

    $taskBash = Join-Path $env:ProgramFiles 'Git\bin\bash.exe'
    if (Test-Path -LiteralPath $taskBash) {
        $taskProbeHarness = Join-Path $taskFixture 'probe-harness.sh'
        $taskHarness = @'
curl() {
    header=$(cat)
    [ "$header" = 'Authorization: Bearer fixture-runner-token' ] || return 98
    case "$*" in *fixture-runner-token*) return 99 ;; esac
    case "$*" in *'--header @-'*) ;; *) return 97 ;; esac
    case "$*" in *http://artex-runner:8789/v1/health) ;; *) return 96 ;; esac
    if [ "$MOCK_RUNNER_STATUS" = transport ]; then return 7; fi
    printf '%s' "$MOCK_RUNNER_STATUS"
}
. "$1"
'@
        [IO.File]::WriteAllText($taskProbeHarness, $taskHarness.Replace("`r`n", "`n"), [Text.Encoding]::ASCII)
        $taskProbeEnvironment = @{}
        foreach ($taskName in @('ARTEX_SANDBOX', 'ARTEX_RUNNER_TOKEN', 'ARTEX_RUNNER_URL', 'MOCK_RUNNER_STATUS')) { $taskProbeEnvironment[$taskName] = [Environment]::GetEnvironmentVariable($taskName, 'Process') }
        try {
            foreach ($taskCase in @(
                @{ Status = '200'; Exit = 0 }, @{ Status = '401'; Exit = 41 }, @{ Status = '409'; Exit = 42 },
                @{ Status = 'transport'; Exit = 42 }, @{ Status = '200'; Exit = 43; EmptyToken = $true },
                @{ Status = '200'; Exit = 43; WrongURL = $true }, @{ Status = '200'; Exit = 43; SandboxOff = $true }
            )) {
                $env:ARTEX_SANDBOX = if ($taskCase.SandboxOff) { 'off' } else { 'required' }
                $env:ARTEX_RUNNER_TOKEN = if ($taskCase.EmptyToken) { '' } else { 'fixture-runner-token' }
                $env:ARTEX_RUNNER_URL = if ($taskCase.WrongURL) { 'http://unrelated.invalid:8789' } else { 'http://artex-runner:8789' }
                $env:MOCK_RUNNER_STATUS = $taskCase.Status
                $taskPreviousAction = $ErrorActionPreference
                try {
                    $ErrorActionPreference = 'Continue'
                    $taskProbeOutput = @(& $taskBash $taskProbeHarness.Replace('\', '/') (Join-Path $PSScriptRoot 'Check-Runner.sh').Replace('\', '/') 2>&1)
                    $taskActualExit = $LASTEXITCODE
                } finally { $ErrorActionPreference = $taskPreviousAction }
                Assert-Startup ($taskActualExit -eq $taskCase.Exit) ('Runner probe returned an unexpected exit code: ' + $taskActualExit)
                Assert-Startup (($taskProbeOutput -join "`n") -notmatch 'fixture-runner-token') 'Runner diagnostics must never reveal the token.'
            }
        } finally {
            foreach ($taskName in $taskProbeEnvironment.Keys) { [Environment]::SetEnvironmentVariable($taskName, $taskProbeEnvironment[$taskName], 'Process') }
        }
        Write-Output 'PASS: real shell probe handles success, unauthorized, Docker failure, transport failure and unsafe configuration (7 scenarios)'
    } else { Write-Output 'SKIP: shell probe execution requires Git Bash.' }
    $taskBuildLog = & $taskNativeDocker -DockerPath $taskWindowsPowerShell -RepoPath $taskFixture -RuntimePath $taskFixture -CommandArgs @('-NoProfile', '-Command', 'Write-Output', 'build-log-fixture') -TimeoutSeconds 10 -LogPrefix 'bombai-update-build'
    $null = & $taskNativeDocker -DockerPath $taskWindowsPowerShell -RepoPath $taskFixture -RuntimePath $taskFixture -CommandArgs @('-NoProfile', '-Command', 'exit', '0') -TimeoutSeconds 10
    Assert-Startup ($taskBuildLog.ExitCode -eq 0 -and (Get-Content -LiteralPath (Join-Path $taskFixture 'bombai-update-build.stdout.log') -Raw) -match 'build-log-fixture') 'Update build diagnostics must survive a later Docker command.'
    Write-Output 'PASS: real build log files survive later startup commands'
    $taskTimeout = & $taskNativeDocker -DockerPath $taskWindowsPowerShell -RepoPath $taskFixture -RuntimePath $taskFixture -CommandArgs @('-NoProfile', '-Command', 'Start-Sleep', '-Seconds', '10') -TimeoutSeconds 1
    Assert-Startup ($taskTimeout.TimedOut -and $taskTimeout.ExitCode -ne 0) 'Hung commands must time out instead of blocking startup indefinitely.'
    Write-Output 'PASS: native command timeout'

    $taskGuardPid = Join-Path $taskFixture 'bombai-launch.pid'
    Set-Content -LiteralPath $taskGuardPid -Value $PID
    $taskGuardFailed = $false
    try { Stop-BombAIWebLauncher -RuntimePath $taskFixture -NodePath (Join-Path $env:ProgramFiles 'nodejs\node.exe') } catch { $taskGuardFailed = $_.Exception.Message -match 'No unrelated process was stopped' }
    Assert-Startup $taskGuardFailed 'Process cleanup must reject a PID belonging to another application.'
    Write-Output 'PASS: web restart rejects unrelated process IDs'

    $taskLegacyRoot = Join-Path $taskFixture 'legacy-full'
    New-Item -ItemType Directory -Path $taskLegacyRoot | Out-Null
    Set-Content -LiteralPath (Join-Path $taskLegacyRoot 'bombai-web.pid') -Value $PID
    $taskGuardFailed = $false
    try { Stop-BombAIWebLauncher -RuntimePath $taskLegacyRoot -NodePath (Join-Path $env:ProgramFiles 'nodejs\node.exe') } catch { $taskGuardFailed = $_.Exception.Message -match 'No unrelated process was stopped' }
    Assert-Startup $taskGuardFailed 'The legacy Full PID record must have the same process ownership protection.'
    Write-Output 'PASS: legacy Full restart rejects unrelated process IDs'

    $taskMixedRoot = Join-Path $taskFixture 'mixed-pids'
    New-Item -ItemType Directory -Path $taskMixedRoot | Out-Null
    $taskMixedScript = Join-Path $taskMixedRoot 'guard-fixture.cjs'
    "const fs=require('node:fs'),path=require('node:path');setInterval(()=>{if(fs.existsSync(path.join(__dirname,'stop.fixture')))process.exit();},100);" | Set-Content -LiteralPath $taskMixedScript -Encoding ASCII
    $taskMixedNode = Start-Process -FilePath (Join-Path $env:ProgramFiles 'nodejs\node.exe') -ArgumentList ('"' + $taskMixedScript + '"') -WindowStyle Hidden -PassThru
    try {
        Set-Content -LiteralPath (Join-Path $taskMixedRoot 'bombai-launch.pid') -Value $taskMixedNode.Id
        Set-Content -LiteralPath (Join-Path $taskMixedRoot 'bombai-web.pid') -Value $PID
        $taskMixedRejected = $false
        try { Stop-BombAIWebLauncher -RuntimePath $taskMixedRoot -NodePath (Join-Path $env:ProgramFiles 'nodejs\node.exe') } catch { $taskMixedRejected = $_.Exception.Message -match 'No unrelated process was stopped' }
        $taskMixedNode.Refresh()
        Assert-Startup ($taskMixedRejected -and -not $taskMixedNode.HasExited) 'All PID records must be validated before any verified process is stopped.'
        Write-Output 'PASS: an invalid legacy record prevents any process termination'
    } finally {
        Set-Content -LiteralPath (Join-Path $taskMixedRoot 'stop.fixture') -Value 'stop'
        if (-not $taskMixedNode.WaitForExit(5000)) { $taskMixedNode.Kill(); $taskMixedNode.WaitForExit() }
        $taskMixedNode.Dispose()
    }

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
    foreach ($taskPidName in @('bombai-launch.pid', 'bombai-web.pid')) {
    Remove-Item -LiteralPath $taskGuardPid -ErrorAction SilentlyContinue
    $taskCurrentPid = Join-Path $taskFixture $taskPidName
    Remove-Item -LiteralPath (Join-Path $taskFixture 'stop.fixture') -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath (Join-Path $taskFixture 'child.pid') -ErrorAction SilentlyContinue
    $taskTree = Start-Process -FilePath $taskNode -ArgumentList ('"' + $taskTreeScript + '"') -WindowStyle Hidden -PassThru
    try {
        Set-Content -LiteralPath $taskCurrentPid -Value $taskTree.Id
        $taskTreeDeadline = [DateTime]::UtcNow.AddSeconds(5)
        while (-not (Test-Path -LiteralPath (Join-Path $taskFixture 'child.pid'))) { if ([DateTime]::UtcNow -gt $taskTreeDeadline) { throw 'Process-tree fixture did not start.' }; Start-Sleep -Milliseconds 100 }
        $taskChildId = [int](Get-Content -LiteralPath (Join-Path $taskFixture 'child.pid'))
        Stop-BombAIWebLauncher -RuntimePath $taskFixture -NodePath $taskNode
        Assert-Startup ($taskTree.WaitForExit(5000)) 'The verified launcher did not stop.'
        Assert-Startup (-not (Get-Process -Id $taskChildId -ErrorAction SilentlyContinue)) 'A child web process was orphaned.'
        Write-Output "PASS: verified Node launcher and its child tree both stop ($taskPidName)"
    } finally {
        Set-Content -LiteralPath (Join-Path $taskFixture 'stop.fixture') -Value 'stop'
        if (-not $taskTree.WaitForExit(5000)) { $taskTree.Kill(); $taskTree.WaitForExit() }
        $taskTree.Dispose()
    }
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

        $taskFullCode = "& '" + (Join-Path $PSScriptRoot 'Launch-BombAI-Full.ps1').Replace("'", "''") + "' -Update -Restart -NoBrowser -NoDialog -RuntimeDirectory '" + $taskFixture.Replace("'", "''") + "' | ConvertTo-Json -Compress"
        $taskFullEncoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($taskFullCode))
        $taskDuplicateFull = & $taskNativeDocker -DockerPath $taskWindowsPowerShell -RepoPath $taskRepo -RuntimePath $taskFixture -CommandArgs @('-NoProfile', '-EncodedCommand', $taskFullEncoded) -TimeoutSeconds 10
        $taskFullStatus = Get-Content -LiteralPath (Join-Path $taskFixture 'bombai-docker.stdout.log') -Raw | ConvertFrom-Json
        Assert-Startup ($taskDuplicateFull.ExitCode -eq 0 -and $taskFullStatus.Starting -and -not $taskFullStatus.Ready) 'Full, update and ordinary launchers must share one lock; switches must reach the common launcher.'
        Write-Output 'PASS: Full update/restart forwards switches and shares the ordinary launcher lock'
    } finally { if ($taskOwnsLaunchMutex) { $taskLaunchMutex.ReleaseMutex() }; $taskLaunchMutex.Dispose() }

    & (Join-Path $PSScriptRoot 'Install-Shortcut.ps1') -DesktopDirectory $taskFixture | Out-Null
    $taskTestShell = New-Object -ComObject WScript.Shell
    $taskTestLink = $taskTestShell.CreateShortcut((Join-Path $taskFixture 'BombAI.lnk'))
    Assert-Startup ($taskTestLink.Arguments -match 'Launch-BombAI.ps1' -and $taskTestLink.Arguments -match '-WindowStyle Hidden') 'The portable shortcut must target the real launcher.'
    Write-Output 'PASS: portable shortcut installation and target verification'

    & (Join-Path $PSScriptRoot 'Install-Shortcut.ps1') -DesktopDirectory $taskFixture -Update | Out-Null
    $taskUpdateLink = $taskTestShell.CreateShortcut((Join-Path $taskFixture 'BombAI Update.lnk'))
    Assert-Startup ($taskUpdateLink.Arguments -match 'Launch-BombAI.ps1' -and $taskUpdateLink.Arguments -match ' -Update' -and $taskUpdateLink.Arguments -match '-WindowStyle Hidden') 'The update shortcut must explicitly request the update workflow.'
    Assert-Startup (Test-Path -LiteralPath (Join-Path $taskFixture 'BombAI.lnk')) 'The update shortcut must not replace the ordinary startup shortcut.'
    Write-Output 'PASS: separate update shortcut preserves ordinary startup'

    $taskDemoCode = "& '" + (Join-Path $PSScriptRoot 'Launch-BombAI.ps1').Replace("'", "''") + "' -Demo -Update -NoBrowser -NoDialog -RuntimeDirectory '" + $taskFixture.Replace("'", "''") + "'"
    $taskDemoEncoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($taskDemoCode))
    $taskDemoUpdate = & $taskNativeDocker -DockerPath $taskWindowsPowerShell -RepoPath $taskRepo -RuntimePath $taskFixture -CommandArgs @('-NoProfile', '-EncodedCommand', $taskDemoEncoded) -TimeoutSeconds 10
    $taskDemoStatus = Get-Content -LiteralPath (Join-Path $taskFixture 'bombai-launch-status.json') -Raw | ConvertFrom-Json
    Assert-Startup ($taskDemoUpdate.ExitCode -ne 0 -and $taskDemoStatus.state -eq 'failed' -and $taskDemoStatus.error -match 'requires the real backend') 'Demo mode must reject an update before starting any services.'
    Write-Output 'PASS: update cannot silently run against demo mode'

    # Exercise the compatibility wrapper's failure path without touching Docker.
    $taskWrapperRoot = Join-Path $taskFixture 'wrapper fixture'
    $taskWrapperScripts = Join-Path $taskWrapperRoot 'scripts\bombai'
    New-Item -ItemType Directory -Path $taskWrapperScripts -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Launch-BombAI-Full.ps1') -Destination $taskWrapperScripts
    @'
param([switch]$NoBrowser,[switch]$NoDialog,[switch]$Update,[switch]$Restart,[string]$RuntimeDirectory)
if (-not $Update -or -not $Restart -or -not $NoBrowser -or -not $NoDialog) { throw 'Wrapper switches were lost.' }
@{ state = 'failed'; error = 'fixture activation failure' } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $RuntimeDirectory 'bombai-launch-status.json')
exit 37
'@ | Set-Content -LiteralPath (Join-Path $taskWrapperScripts 'Launch-BombAI.ps1') -Encoding ASCII
    $taskWrapperCode = "& '" + (Join-Path $taskWrapperScripts 'Launch-BombAI-Full.ps1').Replace("'", "''") + "' -Update -Restart -NoBrowser -NoDialog -RuntimeDirectory '" + $taskFixture.Replace("'", "''") + "'"
    $taskWrapperEncoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($taskWrapperCode))
    $taskWrapperResult = & $taskNativeDocker -DockerPath $taskWindowsPowerShell -RepoPath $taskFixture -RuntimePath $taskFixture -CommandArgs @('-NoProfile', '-EncodedCommand', $taskWrapperEncoded) -TimeoutSeconds 10
    $taskWrapperStatus = Get-Content -LiteralPath (Join-Path $taskFixture 'bombai-full-launch-status.json') -Raw | ConvertFrom-Json
    Assert-Startup ($taskWrapperResult.ExitCode -ne 0 -and $taskWrapperStatus.error -eq 'fixture activation failure') 'Full must propagate update failures and retain its legacy failure status.'
    Write-Output 'PASS: Full wrapper propagates failure and mirrors legacy status'

    Reset-StartupScenario
    $script:Health.Enqueue($true)
    $script:Engine.Enqueue($true)
    Start-BombAIBackend -RepoPath $taskFixture -RuntimePath $taskFixture
    Assert-Startup ($script:Calls.Count -eq 3 -and $script:DesktopStarts -eq 0) 'Even a healthy backend must ensure containers, task model and authenticated runner readiness.'
    Write-Output 'PASS: ensure dependencies even when the backend is already healthy'

    Reset-StartupScenario
    $script:Health.Enqueue($true)
    $script:Engine.Enqueue($true)
    Start-BombAIBackend -RepoPath $taskFixture -RuntimePath $taskFixture
    $taskArgs = $script:Calls[0]
    Assert-Startup ($script:Calls.Count -eq 3 -and $script:DesktopStarts -eq 0) 'Ready Docker should ensure the stack, verify its model and authenticate the runner.'
    Assert-Startup (($taskArgs -join ' ') -match '--project-name bombai') 'Wrong Compose project.'
    foreach ($taskFlag in @('--no-build', '--no-recreate', '--wait')) { Assert-Startup ($taskArgs -contains $taskFlag) "Missing startup control: $taskFlag" }
    Assert-Startup (($taskArgs -join ' ') -match '--pull never') 'Startup must not download images.'
    Assert-Startup (-not ($taskArgs -contains 'down') -and -not ($taskArgs -contains '--remove-orphans')) 'Startup must preserve existing data and unrelated containers.'
    Write-Output 'PASS: start stopped containers without builds, downloads or volume deletion'

    Reset-StartupScenario
    $script:Health.Enqueue($true)
    $script:Engine.Enqueue($true)
    Start-BombAIBackend -RepoPath $taskFixture -RuntimePath $taskFixture -Update
    Assert-Startup ($script:Calls.Count -eq 5) 'Update must build, ensure dependencies, verify the model, activate the backend and authenticate its runner.'
    Assert-Startup (($script:Calls[0] -join ' ') -match 'build artex$') 'Update must build the backend from this checkout first.'
    Assert-Startup ($script:BuildLogs -contains 'bombai-update-build') 'Build logs must survive later Docker commands.'
    $taskActivateArgs = $script:Calls[3]
    foreach ($taskFlag in @('--no-deps', '--no-build', '--force-recreate', '--wait')) { Assert-Startup ($taskActivateArgs -contains $taskFlag) "Missing update control: $taskFlag" }
    Assert-Startup ($taskActivateArgs[-1] -eq 'artex') 'Update must recreate only the backend service.'
    foreach ($taskCall in $script:Calls) {
        Assert-Startup (-not ($taskCall -contains 'down') -and -not ($taskCall -contains '--volumes') -and -not ($taskCall -contains '--remove-orphans')) 'Update must retain installed data, keys and unrelated services.'
    }
    Write-Output 'PASS: explicit update builds and activates only the backend while preserving volumes'

    foreach ($taskTimeout in @($false, $true)) {
        Reset-StartupScenario
        $script:Engine.Enqueue($true)
        $script:ComposeExit = if ($taskTimeout) { 0 } else { 1 }
        $script:ComposeTimedOut = $taskTimeout
        $taskFailed = $false
        try { Start-BombAIBackend -RepoPath $taskFixture -RuntimePath $taskFixture -Update } catch { $taskFailed = $_.Exception.Message -match 'build failed or timed out' }
        Assert-Startup ($taskFailed -and $script:Calls.Count -eq 1) 'A failed or timed-out build must leave the running backend untouched and preserve build diagnostics.'
    }
    Write-Output 'PASS: build failure and timeout never recreate the running backend'

    Reset-StartupScenario
    $script:Engine.Enqueue($true)
    foreach ($taskExit in @(0, 0, 0, 1)) { $script:ComposeExits.Enqueue($taskExit) }
    $taskFailed = $false
    try { Start-BombAIBackend -RepoPath $taskFixture -RuntimePath $taskFixture -Update } catch { $taskFailed = $_.Exception.Message -match 'updated backend did not become ready' }
    Assert-Startup ($taskFailed -and $script:Calls.Count -eq 4) 'An activation failure must not be reported as a successful update.'
    Write-Output 'PASS: update activation failures remain visible'

    Reset-StartupScenario
    $script:Health.Enqueue($true)
    $script:Engine.Enqueue($false); $script:Engine.Enqueue($true)
    Start-BombAIBackend -RepoPath $taskFixture -RuntimePath $taskFixture
    Assert-Startup ($script:DesktopStarts -eq 1 -and $script:Calls.Count -eq 3) 'Docker Desktop must start before Compose.'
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
    $taskRunnerReady = Repair-BombAIRunnerConnection -DockerPath $taskWindowsPowerShell -RepoPath $taskFixture -RuntimePath $taskFixture
    Assert-Startup ($taskRunnerReady.Authenticated -and -not $taskRunnerReady.Recreated -and $script:Calls.Count -eq 1) 'A matching runner token must not restart any container.'
    Assert-Startup (($script:Calls[0] -join ' ') -match 'exec -T artex sh$') 'Runner readiness must be checked from the backend, not the runner healthcheck.'
    Assert-Startup ($script:InputPaths[0] -eq (Join-Path $PSScriptRoot 'Check-Runner.sh')) 'The fixed credential-free probe must be passed through stdin.'
    Write-Output 'PASS: healthy backend-to-runner authentication avoids recreation'

    Reset-StartupScenario
    foreach ($taskExit in @(41, 0, 0)) { $script:ComposeExits.Enqueue($taskExit) }
    $taskRunnerRepair = Repair-BombAIRunnerConnection -DockerPath $taskWindowsPowerShell -RepoPath $taskFixture -RuntimePath $taskFixture
    $taskRepairArgs = $script:Calls[1]
    Assert-Startup ($taskRunnerRepair.Authenticated -and $taskRunnerRepair.Recreated -and $script:Calls.Count -eq 3) 'A 401 must recreate once and authenticate again before reporting success.'
    Assert-Startup (($taskRepairArgs -join ' ') -match '--no-deps.*--force-recreate.*artex-runner artex$') 'Both services must reload the same configuration without touching dependencies.'
    foreach ($taskForbidden in @('down', '--volumes', '--remove-orphans', 'postgres', 'ollama')) { Assert-Startup (-not ($taskRepairArgs -contains $taskForbidden)) 'Runner repair must retain data and unrelated services.' }
    Write-Output 'PASS: token mismatch recreates only the runner/backend pair and verifies authentication'

    foreach ($taskProbeExit in @(42, 43)) {
        Reset-StartupScenario
        $script:ComposeExit = $taskProbeExit
        $taskFailed = $false
        try { Repair-BombAIRunnerConnection -DockerPath $taskWindowsPowerShell -RepoPath $taskFixture -RuntimePath $taskFixture } catch { $taskFailed = $_.Exception.Message -match 'readiness check failed' }
        Assert-Startup ($taskFailed -and $script:Calls.Count -eq 1) 'Transport and configuration failures must not trigger token repair.'
    }
    Write-Output 'PASS: non-authentication failures never trigger container recreation'

    Reset-StartupScenario
    foreach ($taskExit in @(41, 0, 41)) { $script:ComposeExits.Enqueue($taskExit) }
    $taskFailed = $false
    try { Repair-BombAIRunnerConnection -DockerPath $taskWindowsPowerShell -RepoPath $taskFixture -RuntimePath $taskFixture } catch { $taskFailed = $_.Exception.Message -match 'still failing after recreation' }
    Assert-Startup ($taskFailed -and $script:Calls.Count -eq 3) 'Persistent authentication failure must stop after one recreation.'
    Write-Output 'PASS: persistent runner rejection fails closed without a restart loop'

    Reset-StartupScenario
    foreach ($taskExit in @(41, 1)) { $script:ComposeExits.Enqueue($taskExit) }
    $taskFailed = $false
    try { Repair-BombAIRunnerConnection -DockerPath $taskWindowsPowerShell -RepoPath $taskFixture -RuntimePath $taskFixture } catch { $taskFailed = $_.Exception.Message -match 'recreation failed' }
    Assert-Startup ($taskFailed -and $script:Calls.Count -eq 2) 'A failed pair recreation must never report a repaired runner.'
    Write-Output 'PASS: runner repair activation failure remains visible'

    Reset-StartupScenario
    $script:ComposeTimedOut = $true
    $taskFailed = $false
    try { Repair-BombAIRunnerConnection -DockerPath $taskWindowsPowerShell -RepoPath $taskFixture -RuntimePath $taskFixture } catch { $taskFailed = $_.Exception.Message -match 'readiness check failed' }
    Assert-Startup ($taskFailed -and $script:Calls.Count -eq 1) 'A timed-out probe must not be treated as a token rejection.'
    Write-Output 'PASS: probe timeout blocks readiness without recreation'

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
