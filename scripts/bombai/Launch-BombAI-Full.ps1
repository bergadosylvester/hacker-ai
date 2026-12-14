# Compatibility entry point. Both shortcuts share one lock, PID record,
# readiness check and update/restart implementation.
[CmdletBinding()]
param(
    [switch]$NoBrowser,
    [switch]$NoDialog,
    [switch]$Restart,
    [switch]$Update,
    [string]$RuntimeDirectory
)
$ErrorActionPreference = 'Stop'
$taskRepo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$taskRuntime = if ($RuntimeDirectory) { [IO.Path]::GetFullPath($RuntimeDirectory) } else { Join-Path $taskRepo '.bombai-runtime' }
$taskSucceeded = $false
try {
    & (Join-Path $PSScriptRoot 'Launch-BombAI.ps1') @PSBoundParameters
    $taskSucceeded = $?
} finally {
    # Preserve the legacy status location for existing desktop installations.
    $taskStatus = Join-Path $taskRuntime 'bombai-launch-status.json'
    if (Test-Path -LiteralPath $taskStatus) {
        Copy-Item -LiteralPath $taskStatus -Destination (Join-Path $taskRuntime 'bombai-full-launch-status.json') -Force
    }
}
if (-not $taskSucceeded) { exit 1 }
