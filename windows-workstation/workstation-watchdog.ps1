$ErrorActionPreference = 'Stop'
$task = Get-ScheduledTask -TaskName 'Allen Workstation'
$node = Join-Path $PSScriptRoot 'runtime\node-v22.22.0-win-x64\node.exe'
$server = Join-Path $PSScriptRoot 'workstation-server.mjs'
if ($task.Actions.Count -ne 1 -or [IO.Path]::GetFullPath($task.Actions[0].Execute) -ne $node -or
    $task.Actions[0].Arguments.Trim('"') -ne $server) { throw 'Unexpected workstation task action.' }
$state = Join-Path $PSScriptRoot 'workstation-private\watchdog-misses.json'
try {
    $reply = Invoke-RestMethod 'http://127.0.0.1:8765/workstation/live' -TimeoutSec 4
    $healthy = $reply.service -eq 'allen-workstation' -and $reply.schema -eq 1
} catch { $healthy = $false }
if ($healthy) {
    if (Test-Path -LiteralPath $state) { Remove-Item -LiteralPath $state }
    return
}
$listeners = @(Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue)
if ($task.State -ne 'Running') {
    if ($listeners.Count) { throw 'Workstation port occupied while its scheduled task is stopped.' }
    Start-ScheduledTask -InputObject $task
    return
}
# A slow first start is allowed. Only restart the registered action if the same
# process has missed three probes spanning at least two minutes.
$owned = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
    $_.ExecutablePath -eq $node -and $_.CommandLine -match ('\s"' + [regex]::Escape($server) + '"\s*$')
})
if ($owned.Count -ne 1 -or @($listeners | Where-Object { $_.OwningProcess -ne $owned[0].ProcessId }).Count) {
    throw 'Workstation process ownership could not be confirmed.'
}
$old = $null
if (Test-Path -LiteralPath $state) { try { $old = Get-Content -LiteralPath $state -Raw | ConvertFrom-Json } catch {} }
$now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$first = $now
$misses = 1
if ($old.processId -eq $owned[0].ProcessId -and $old.started -eq $owned[0].CreationDate.ToString('o') -and
    $old.last -le $now -and $now - $old.last -le 150) {
    $first = $old.first
    $misses += $old.misses
}
$record = @{ processId=$owned[0].ProcessId; started=$owned[0].CreationDate.ToString('o'); first=$first; last=$now; misses=$misses }
[IO.File]::WriteAllText($state, ($record | ConvertTo-Json -Compress))
if ($misses -ge 3 -and ($now - $first) -ge 115) {
    Stop-ScheduledTask -InputObject $task
    for ($i = 0; $i -lt 25 -and (Get-ScheduledTask -TaskName $task.TaskName).State -eq 'Running'; $i++) { Start-Sleep -Milliseconds 200 }
    if ((Get-ScheduledTask -TaskName $task.TaskName).State -eq 'Running') { throw 'Workstation task did not exit.' }
    Start-ScheduledTask -InputObject $task
    Remove-Item -LiteralPath $state
}
