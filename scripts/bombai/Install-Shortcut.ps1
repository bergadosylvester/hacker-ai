[CmdletBinding()]
param([string]$RuntimeDirectory, [string]$DesktopDirectory, [switch]$Full)
$ErrorActionPreference = 'Stop'
$taskRepo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
# -Full targets the Docker engine launcher (Mode B, port 8787); the default is the
# lightweight public-analyzer launcher (Node only, port 3187).
$taskLauncher = Join-Path $PSScriptRoot $(if ($Full) { 'Launch-BombAI-Full.ps1' } else { 'Launch-BombAI.ps1' })
$taskDesktop = if ($DesktopDirectory) { [IO.Path]::GetFullPath($DesktopDirectory) } else { [Environment]::GetFolderPath('Desktop') }
if (-not (Test-Path -LiteralPath $taskDesktop)) { throw 'The desktop folder does not exist.' }
$taskShortcut = Join-Path $taskDesktop $(if ($Full) { 'BombAI (Full).lnk' } else { 'BombAI.lnk' })
$taskShell = New-Object -ComObject WScript.Shell
$taskLink = $taskShell.CreateShortcut($taskShortcut)
$taskLink.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$taskArguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "' + $taskLauncher + '"'
if ($RuntimeDirectory) { $taskArguments += ' -RuntimeDirectory "' + [IO.Path]::GetFullPath($RuntimeDirectory) + '"' }
$taskLink.Arguments = $taskArguments
$taskLink.WorkingDirectory = $taskRepo
$taskLink.Description = if ($Full) { 'Start Docker, the BombAI engine and the analyzer, then open BombAI' } else { 'Start Docker, BombAI services and local AI, then open BombAI' }
$taskLink.WindowStyle = 7
if (-not $taskLink.IconLocation) { $taskLink.IconLocation = $taskLink.TargetPath + ',0' }
$taskLink.Save()
$taskVerified = $taskShell.CreateShortcut($taskShortcut)
if ($taskVerified.Arguments -ne $taskArguments -or $taskVerified.WorkingDirectory -ne $taskRepo) { throw 'The shortcut could not be verified after saving.' }
[PSCustomObject]@{ Shortcut = $taskShortcut; Launcher = $taskLauncher }
