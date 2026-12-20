# Operator launcher for the fixture or a separately approved two-request diagnostic pilot. No Tirion process is started.
[CmdletBinding(DefaultParameterSetName = 'Fixture')]
param(
    [Parameter(Mandatory, ParameterSetName = 'Fixture')][switch]$Fixture,
    [Parameter(Mandatory, ParameterSetName = 'Diagnostic')][switch]$AuthorizeDiagnosticPilot,
    [Parameter(Mandatory, ParameterSetName = 'Diagnostic')][string]$ApprovedRevision,
    [Parameter(Mandatory, ParameterSetName = 'Local')][switch]$UseLocalOllama,
    [Parameter(ParameterSetName = 'Fixture')][Parameter(ParameterSetName = 'Local')][switch]$StopAtHandoff
)

$ErrorActionPreference = 'Stop'
$keyName = 'CHRONOGUARD_PILOT_OPENAI_KEY'
$heldLiveRevisions = @('ad1d208d38d814da9b1add2e07b4bfcfa4ab37d0', '1faaa543c93c648c87b1232541cf8945130a6c50')
if (-not $Fixture -and -not $AuthorizeDiagnosticPilot -and -not $UseLocalOllama) { throw 'Select fixture, local, or diagnostic mode explicitly.' }
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).ProviderPath
$git = Get-Command git.exe -CommandType Application | Select-Object -First 1
$node = Get-Command node.exe -CommandType Application | Select-Object -First 1
$head = & $git.Source -C $root rev-parse --verify HEAD
if ($LASTEXITCODE -ne 0 -or $head -cnotmatch '^(?:[a-f0-9]{40}|[a-f0-9]{64})$') {
    throw 'Could not resolve the full checkout revision.'
}
if ($AuthorizeDiagnosticPilot -and ($heldLiveRevisions -ccontains $head -or $head -cne $ApprovedRevision)) {
    throw 'Checkout does not match a separately approved diagnostic revision; previous pilots are held.'
}
$changes = & $git.Source --no-optional-locks -C $root status --porcelain --untracked-files=no
if ($LASTEXITCODE -ne 0 -or $changes) { throw 'Tracked checkout must be clean for the pilot.' }

$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $node.Source
$start.WorkingDirectory = $root
$start.UseShellExecute = $false
$mode = if ($AuthorizeDiagnosticPilot) { '--authorize-live --approved-diagnostic-revision {0}' -f $head }
    elseif ($UseLocalOllama) { '--local-ollama' }
    else { '--fixture' }
$start.Arguments = '--import tsx src/mission/cli.ts --revision {0} --git-exe "{1}" {2}' -f $head, $git.Source, $mode
if ($StopAtHandoff) { $start.Arguments += ' --stop-at-handoff' }
$start.EnvironmentVariables.Remove($keyName)
$start.EnvironmentVariables.Remove('NODE_OPTIONS')
$start.EnvironmentVariables.Remove('NODE_PATH')
$start.EnvironmentVariables['TSX_DISABLE_CACHE'] = '1'

$secret = $null
$pointer = [IntPtr]::Zero
$child = $null
try {
    if ($AuthorizeDiagnosticPilot) {
        try {
            $secret = Read-Host 'Dedicated OpenAI pilot key' -AsSecureString
            if ($null -eq $secret -or $secret.Length -eq 0) { throw 'No pilot key entered.' }
            $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
            $start.EnvironmentVariables[$keyName] = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
            if ([string]::IsNullOrWhiteSpace($start.EnvironmentVariables[$keyName])) { throw 'No pilot key entered.' }
            Write-Host 'Pilot credential is present in the child launch environment (value not shown).'
        } finally {
            if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
            if ($null -ne $secret) { $secret.Dispose() }
        }
    }
    try {
        $child = [System.Diagnostics.Process]::Start($start)
    } finally {
        $start.EnvironmentVariables.Remove($keyName)
    }
    $child.WaitForExit()
    $code = $child.ExitCode
} finally {
    $start.EnvironmentVariables.Remove($keyName)
    if ($null -ne $child) { $child.Dispose() }
}
exit $code
