#Requires -Version 7.3
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position=0)]
    [ValidateSet('briefing','trace','catalog','playbook')]
    [string] $Action,

    [Parameter(Mandatory)]
    [string] $ToolRoot,

    [string] $Snapshot,
    [string] $Key,
    [ValidateSet('upstream','downstream')]
    [string] $Direction = 'downstream',
    [string] $Request
)

$ErrorActionPreference = 'Stop'
function Get-LocalPath([string] $Path, [string] $Name, [bool] $Directory = $false) {
    if ([string]::IsNullOrWhiteSpace($Path) -or $Path -match '^(?:[\\/]{2}|[a-z]+://)') {
        throw "$Name must be an explicit local path."
    }
    $item = Get-Item -LiteralPath $Path
    if ($item.PSProvider.Name -ne 'FileSystem' -or $Directory -ne $item.PSIsContainer) {
        throw "$Name must be a local filesystem item of the expected type."
    }
    if ($item.FullName -match '^[\\/]{2}') { throw "$Name must not be a network path." }
    return $item.FullName
}

$root = Get-LocalPath $ToolRoot 'ToolRoot' $true
$nodeInfo = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $nodeInfo) { throw 'Select a verified Node 22.13+ toolchain on PATH.' }
$node = $nodeInfo.Source
# Compare only the fixed package paths for the caller's already verified tool root.
$cli = Join-Path $root 'node_modules/@victframework/cli/bin/vict.mjs'
$scaffold = Join-Path $root 'node_modules/@victframework/scaffolder/dist/cli.js'
switch ($Action) {
    'briefing' {
        $app = @( (Get-LocalPath $cli 'VICT CLI'), 'briefing', (Get-LocalPath $Snapshot 'Snapshot'), '--json' )
    }
    'trace' {
        if ([string]::IsNullOrWhiteSpace($Key) -or $Key.StartsWith('-')) {
            throw 'Key must be a structural key from the exact snapshot briefing.'
        }
        $app = @( (Get-LocalPath $cli 'VICT CLI'), 'trace', (Get-LocalPath $Snapshot 'Snapshot'), $Key, $Direction, '--json' )
    }
    'catalog' {
        $app = @( (Get-LocalPath $scaffold 'VICT scaffolder CLI'), 'catalog' )
    }
    'playbook' {
        $app = @( (Get-LocalPath $scaffold 'VICT scaffolder CLI'), 'playbook', (Get-LocalPath $Request 'Request') )
    }
}

# Use ArgumentList rather than shell re-parsing of quoted structural JSON keys.
$info = [System.Diagnostics.ProcessStartInfo]::new($node)
$info.UseShellExecute = $false
$info.RedirectStandardOutput = $true
$info.RedirectStandardError = $true
foreach ($arg in $app) { $info.ArgumentList.Add($arg) }
$process = [System.Diagnostics.Process]::Start($info)
try {
    $stdout = $process.StandardOutput.ReadToEndAsync()
    $stderr = $process.StandardError.ReadToEndAsync()
    $process.WaitForExit()
    $status = $process.ExitCode
    $result = $stdout.GetAwaiter().GetResult().TrimEnd([char]13,[char]10)
    $diagnostic = $stderr.GetAwaiter().GetResult()
    if ($result.Length -gt 0) { Write-Output -NoEnumerate $result }
    if ($diagnostic.Length -gt 0) { [Console]::Error.Write($diagnostic) }
} finally {
    $process.Dispose()
}
exit $status
