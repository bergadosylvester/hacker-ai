# Startup support for an already-deployed Windows/Docker Desktop installation.
# Dot-source this file; loading it never starts services.

function Test-BombAIBackendReady {
    try {
        $bombaiHealth = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/api/health' -TimeoutSec 3
        return ($bombaiHealth.ok -eq $true)
    } catch { return $false }
}

function Write-BombAIStartupLog {
    param([string]$RuntimePath, [string]$Message)
    Add-Content -LiteralPath (Join-Path $RuntimePath 'bombai-startup.log') -Value ('{0:o} {1}' -f (Get-Date), $Message)
    if ($script:BombAIStartupProgress) { & $script:BombAIStartupProgress $Message }
}

function Invoke-BombAIDocker {
    param([string]$DockerPath, [string]$RepoPath, [string]$RuntimePath, [string[]]$CommandArgs, [int]$TimeoutSeconds = 15,
        [ValidatePattern('^bombai-[a-z-]+$')][string]$LogPrefix = 'bombai-docker', [string]$InputPath)
    $bombaiOut = Join-Path $RuntimePath ($LogPrefix + '.stdout.log')
    $bombaiErr = Join-Path $RuntimePath ($LogPrefix + '.stderr.log')
    # Arguments are fixed CLI flags/service names, without credentials or paths.
    # The working directory locates the Compose files, including when it has spaces.
    $bombaiInput = @{}
    if ($InputPath) { $bombaiInput.RedirectStandardInput = $InputPath }
    $bombaiCommand = Start-Process -FilePath $DockerPath -ArgumentList $CommandArgs -WorkingDirectory $RepoPath -WindowStyle Hidden -PassThru -RedirectStandardOutput $bombaiOut -RedirectStandardError $bombaiErr @bombaiInput
    try {
        # Windows PowerShell 5.1 can lose ExitCode after WaitForExit unless the
        # native process handle is acquired while the process is running.
        $null = $bombaiCommand.Handle
        $bombaiCommandDeadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
        while (-not $bombaiCommand.WaitForExit(250)) {
            if ($script:BombAIStartupProgress) { & $script:BombAIStartupProgress $null }
            if ([DateTime]::UtcNow -ge $bombaiCommandDeadline) {
                $bombaiCommand.Kill()
                $bombaiCommand.WaitForExit()
                return [PSCustomObject]@{ ExitCode = -1; TimedOut = $true }
            }
        }
        $bombaiCommand.WaitForExit()
        $bombaiExit = $bombaiCommand.ExitCode
        if ($null -eq $bombaiExit) { throw 'Windows did not return the Docker command exit code.' }
        return [PSCustomObject]@{ ExitCode = $bombaiExit; TimedOut = $false }
    } finally { $bombaiCommand.Dispose() }
}

function Test-BombAIDockerReady {
    param([string]$DockerPath, [string]$RepoPath, [string]$RuntimePath)
    $bombaiInfo = Invoke-BombAIDocker -DockerPath $DockerPath -RepoPath $RepoPath -RuntimePath $RuntimePath -CommandArgs @('info', '--format', '{{.ServerVersion}}') -TimeoutSeconds 5
    return ($bombaiInfo.ExitCode -eq 0)
}

function Start-BombAIDesktop {
    $bombaiDesktop = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (-not (Test-Path -LiteralPath $bombaiDesktop)) { throw 'Docker Desktop is not installed. Install it using docs/bombai/deployment.md, then launch BombAI again.' }
    if (-not (Get-Process -Name 'Docker Desktop' -ErrorAction SilentlyContinue)) {
        Start-Process -FilePath $bombaiDesktop -WindowStyle Hidden | Out-Null
    }
}

function Wait-BombAIStartup {
    param([scriptblock]$Ready, [int]$TimeoutSeconds, [string]$Failure)
    $bombaiDeadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        if ($script:BombAIStartupProgress) { & $script:BombAIStartupProgress $null }
        if (& $Ready) { return }
        if ([DateTime]::UtcNow -ge $bombaiDeadline) { throw $Failure }
        Start-Sleep -Seconds 2
    } while ($true)
}

function Get-BombAIComposeArguments {
    return @('compose', '--project-name', 'bombai', '-f', 'docker-compose.yml', '-f', 'docker-compose.desktop.yml', '-f', 'docker-compose.ollama.yml', '-f', 'docker-compose.bombai-local.yml')
}

function Repair-BombAIRunnerConnection {
    param([string]$DockerPath, [string]$RepoPath, [string]$RuntimePath, [int]$TimeoutSeconds = 180)
    $bombaiCompose = @(Get-BombAIComposeArguments)
    $bombaiProbeArgs = $bombaiCompose + @('exec', '-T', 'artex', 'sh')
    $bombaiProbePath = Join-Path $PSScriptRoot 'Check-Runner.sh'
    Write-BombAIStartupLog -RuntimePath $RuntimePath -Message 'Checking runner authentication from the backend container.'
    $bombaiProbe = Invoke-BombAIDocker -DockerPath $DockerPath -RepoPath $RepoPath -RuntimePath $RuntimePath -CommandArgs $bombaiProbeArgs -InputPath $bombaiProbePath -TimeoutSeconds 20 -LogPrefix 'bombai-runner-check'
    if ($bombaiProbe.TimedOut -or $bombaiProbe.ExitCode -notin @(0, 41)) {
        throw "Sandbox runner readiness check failed. Details: $RuntimePath\bombai-runner-check.stdout.log and bombai-runner-check.stderr.log"
    }
    $bombaiRecreated = $false
    if ($bombaiProbe.ExitCode -eq 41) {
        Write-BombAIStartupLog -RuntimePath $RuntimePath -Message 'Runner rejected the backend token. Recreating the runner and backend from the same Compose configuration, retaining all volumes.'
        $bombaiRepair = Invoke-BombAIDocker -DockerPath $DockerPath -RepoPath $RepoPath -RuntimePath $RuntimePath -CommandArgs ($bombaiCompose + @('up', '-d', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', '--wait', '--wait-timeout', "$TimeoutSeconds", 'artex-runner', 'artex')) -TimeoutSeconds ($TimeoutSeconds + 30) -LogPrefix 'bombai-runner-repair'
        if ($bombaiRepair.TimedOut -or $bombaiRepair.ExitCode -ne 0) {
            throw "Runner/backend recreation failed. Details: $RuntimePath\bombai-runner-repair.stdout.log and bombai-runner-repair.stderr.log"
        }
        $bombaiRecreated = $true
        $bombaiProbe = Invoke-BombAIDocker -DockerPath $DockerPath -RepoPath $RepoPath -RuntimePath $RuntimePath -CommandArgs $bombaiProbeArgs -InputPath $bombaiProbePath -TimeoutSeconds 20 -LogPrefix 'bombai-runner-check'
        if ($bombaiProbe.TimedOut -or $bombaiProbe.ExitCode -ne 0) {
            throw "Runner authentication is still failing after recreation. No further restart was attempted. Details: $RuntimePath\bombai-runner-check.stdout.log and bombai-runner-check.stderr.log"
        }
    }
    Write-BombAIStartupLog -RuntimePath $RuntimePath -Message 'Backend-to-runner authentication and Docker readiness passed.'
    return [PSCustomObject]@{ Authenticated = $true; Recreated = $bombaiRecreated }
}

function Start-BombAIBackend {
    param([string]$RepoPath, [string]$RuntimePath, [int]$DockerStartupTimeoutSeconds = 180, [int]$BackendTimeoutSeconds = 180,
        [switch]$Update, [int]$BuildTimeoutSeconds = 1800)
    if (-not (Test-Path -LiteralPath (Join-Path $RepoPath '.env'))) {
        throw 'BombAI has not been deployed in this folder (.env is missing). Complete docs/bombai/deployment.md once, then use the shortcut.'
    }
    $bombaiDockerCommand = Get-Command docker.exe -ErrorAction SilentlyContinue
    $bombaiDocker = if ($bombaiDockerCommand) { $bombaiDockerCommand.Source } else { Join-Path $env:ProgramFiles 'Docker\Docker\resources\bin\docker.exe' }
    if (-not (Test-Path -LiteralPath $bombaiDocker)) { throw 'Docker Desktop is required to start the BombAI backend.' }
    foreach ($bombaiFile in @('docker-compose.yml', 'docker-compose.desktop.yml', 'docker-compose.ollama.yml', 'docker-compose.bombai-local.yml')) {
        if (-not (Test-Path -LiteralPath (Join-Path $RepoPath $bombaiFile))) { throw "The BombAI deployment file $bombaiFile is missing." }
    }
    if (-not (Test-BombAIDockerReady -DockerPath $bombaiDocker -RepoPath $RepoPath -RuntimePath $RuntimePath)) {
        Write-BombAIStartupLog -RuntimePath $RuntimePath -Message 'Starting Docker Desktop and waiting for the Linux engine.'
        Start-BombAIDesktop
        Wait-BombAIStartup -Ready { Test-BombAIDockerReady -DockerPath $bombaiDocker -RepoPath $RepoPath -RuntimePath $RuntimePath } -TimeoutSeconds $DockerStartupTimeoutSeconds -Failure "Docker Desktop did not become ready. Check its WSL/engine status and that your Windows account can use Docker. Details: $RuntimePath\bombai-docker.stderr.log"
    }
    $bombaiCompose = @(Get-BombAIComposeArguments)
    if ($Update) {
        Write-BombAIStartupLog -RuntimePath $RuntimePath -Message 'Building the updated BombAI backend from this checkout. See bombai-update-build.stdout.log and bombai-update-build.stderr.log for progress.'
        $bombaiBuild = Invoke-BombAIDocker -DockerPath $bombaiDocker -RepoPath $RepoPath -RuntimePath $RuntimePath -CommandArgs ($bombaiCompose + @('build', 'artex')) -TimeoutSeconds $BuildTimeoutSeconds -LogPrefix 'bombai-update-build'
        if ($bombaiBuild.ExitCode -ne 0 -or $bombaiBuild.TimedOut) {
            throw "The backend update build failed or timed out. The running backend was not recreated. Details: $RuntimePath\bombai-update-build.stdout.log and bombai-update-build.stderr.log"
        }
    }
    Write-BombAIStartupLog -RuntimePath $RuntimePath -Message 'Starting the installed BombAI backend containers; keeping existing images, configuration and volumes.'
    $bombaiUp = Invoke-BombAIDocker -DockerPath $bombaiDocker -RepoPath $RepoPath -RuntimePath $RuntimePath -CommandArgs ($bombaiCompose + @('up', '-d', '--no-build', '--pull', 'never', '--no-recreate', '--wait', '--wait-timeout', "$BackendTimeoutSeconds")) -TimeoutSeconds ($BackendTimeoutSeconds + 30)
    if ($bombaiUp.ExitCode -ne 0) {
        throw "The BombAI containers could not start. Startup reuses installed images; for a first installation or missing images, follow docs/bombai/deployment.md. Details: $RuntimePath\bombai-docker.stderr.log"
    }
    $bombaiModelCheck = Invoke-BombAIDocker -DockerPath $bombaiDocker -RepoPath $RepoPath -RuntimePath $RuntimePath -CommandArgs ($bombaiCompose + @('exec', '-T', 'ollama', 'ollama', 'show', 'bombai-whiterabbitneo-v3-7b:tools')) -TimeoutSeconds 20
    if ($bombaiModelCheck.ExitCode -ne 0) { throw 'The Docker WhiteRabbitNeo model is missing. Complete the one-time model setup in docs/bombai/deployment.md, then launch BombAI again.' }
    if ($Update) {
        Write-BombAIStartupLog -RuntimePath $RuntimePath -Message 'Activating the updated backend while retaining the existing database, keys, profiles and model volumes.'
        $bombaiActivate = Invoke-BombAIDocker -DockerPath $bombaiDocker -RepoPath $RepoPath -RuntimePath $RuntimePath -CommandArgs ($bombaiCompose + @('up', '-d', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', '--wait', '--wait-timeout', "$BackendTimeoutSeconds", 'artex')) -TimeoutSeconds ($BackendTimeoutSeconds + 30)
        if ($bombaiActivate.ExitCode -ne 0 -or $bombaiActivate.TimedOut) {
            throw "The updated backend did not become ready. Details: $RuntimePath\bombai-docker.stdout.log and bombai-docker.stderr.log. Correct the error and run the update again."
        }
    }
    Wait-BombAIStartup -Ready { Test-BombAIBackendReady } -TimeoutSeconds 45 -Failure "The containers started but the BombAI backend is not responding on port 8787. Details: $RuntimePath\bombai-docker.stderr.log"
    $null = Repair-BombAIRunnerConnection -DockerPath $bombaiDocker -RepoPath $RepoPath -RuntimePath $RuntimePath -TimeoutSeconds $BackendTimeoutSeconds
    Write-BombAIStartupLog -RuntimePath $RuntimePath -Message 'Backend health check passed.'
}

function Get-BombAILocalModels {
    try {
        $bombaiModels = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 3
        return $bombaiModels
    } catch { return $null }
}

function Stop-BombAIWebLauncher {
    param([string]$RuntimePath, [string]$NodePath)
    # Migrate installations started by the former Full launcher too. Validate
    # every live record before stopping anything; a stale/reused PID is rejected.
    $bombaiPidPaths = @(@('bombai-launch.pid', 'bombai-web.pid') | ForEach-Object { Join-Path $RuntimePath $_ } | Where-Object { Test-Path -LiteralPath $_ })
    if (-not $bombaiPidPaths.Count) { throw 'The running BombAI web launcher has no PID record; close it before restarting.' }
    $bombaiLaunchers = @()
    foreach ($bombaiPidPath in $bombaiPidPaths) {
        $bombaiLauncherId = 0
        if (-not [int]::TryParse((Get-Content -LiteralPath $bombaiPidPath -Raw).Trim(), [ref]$bombaiLauncherId) -or $bombaiLauncherId -le 0) {
            throw 'The recorded PID is invalid. No unrelated process was stopped.'
        }
        $bombaiProcess = Get-Process -Id $bombaiLauncherId -ErrorAction SilentlyContinue
        if (-not $bombaiProcess) { continue }
        if ($bombaiProcess.ProcessName -ne 'node' -or $bombaiProcess.Path -ne $NodePath -or [Math]::Abs(($bombaiProcess.StartTime - (Get-Item -LiteralPath $bombaiPidPath).LastWriteTime).TotalSeconds) -gt 10) {
            throw 'The recorded PID no longer identifies the BombAI web launcher. No unrelated process was stopped.'
        }
        $bombaiLaunchers += $bombaiLauncherId
    }
    # On Windows, killing only the parent Node process can leave Next.js and
    # the analyzer listening. This verified launcher owns its entire child tree.
    foreach ($bombaiLauncherId in @($bombaiLaunchers | Select-Object -Unique)) {
        & (Join-Path $env:SystemRoot 'System32\taskkill.exe') /PID $bombaiLauncherId /T /F | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'The recorded BombAI web process tree could not be stopped.' }
    }
}

function Start-BombAIModelServer {
    param([string]$OllamaPath, [string]$RuntimePath)
    $bombaiPreviousHost = $env:OLLAMA_HOST
    $bombaiPreviousCloud = $env:OLLAMA_NO_CLOUD
    try {
        $env:OLLAMA_HOST = '127.0.0.1:11434'
        $env:OLLAMA_NO_CLOUD = '1'
        Start-Process -FilePath $OllamaPath -ArgumentList 'serve' -WindowStyle Hidden -RedirectStandardOutput (Join-Path $RuntimePath 'bombai-ollama.stdout.log') -RedirectStandardError (Join-Path $RuntimePath 'bombai-ollama.stderr.log') | Out-Null
    } finally {
        $env:OLLAMA_HOST = $bombaiPreviousHost
        $env:OLLAMA_NO_CLOUD = $bombaiPreviousCloud
    }
}

function Get-BombAIOllamaPath {
    $bombaiOllamaCommand = Get-Command ollama.exe -ErrorAction SilentlyContinue
    if ($bombaiOllamaCommand) { return $bombaiOllamaCommand.Source }
    return (Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe')
}

function Start-BombAILocalModel {
    param([string]$RepoPath, [string]$RuntimePath)
    Write-BombAIStartupLog -RuntimePath $RuntimePath -Message 'Checking local WhiteRabbitNeo for the assistant and Blueprints.'
    $bombaiModels = Get-BombAILocalModels
    $bombaiOllama = Get-BombAIOllamaPath
    if ($null -eq $bombaiModels) {
        if (-not (Test-Path -LiteralPath $bombaiOllama)) { throw 'Local Ollama is not installed. Complete the one-time setup in docs/bombai/deployment.md.' }
        Write-BombAIStartupLog -RuntimePath $RuntimePath -Message 'Starting the local Ollama service.'
        Start-BombAIModelServer -OllamaPath $bombaiOllama -RuntimePath $RuntimePath
        Wait-BombAIStartup -Ready { $null -ne (Get-BombAILocalModels) } -TimeoutSeconds 60 -Failure "Local Ollama did not become ready. Details: $RuntimePath\bombai-ollama.stderr.log"
        $bombaiModels = Get-BombAILocalModels
    }
    if (-not (@($bombaiModels.models | Where-Object { $_.name -eq 'bombai-whiterabbitneo-v3-7b:tools' }).Count)) {
        throw 'The local bombai-whiterabbitneo-v3-7b:tools model is missing. Create it using docs/bombai/WhiteRabbitNeo.Modelfile as described in the deployment manual. Startup does not download large model files.'
    }
    Write-BombAIStartupLog -RuntimePath $RuntimePath -Message 'Local WhiteRabbitNeo service and installed model are ready.'
}
