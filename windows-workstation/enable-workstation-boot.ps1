#Requires -RunAsAdministrator
$ErrorActionPreference = 'Stop'
$task = Get-ScheduledTask -TaskName 'Allen Workstation'
if ($task.Actions.Count -ne 1 -or [IO.Path]::GetFullPath($task.Actions[0].Execute) -ne (Join-Path $PSScriptRoot 'runtime\node-v22.22.0-win-x64\node.exe') -or
    $task.Actions[0].Arguments.Trim('"') -ne (Join-Path $PSScriptRoot 'workstation-server.mjs')) {
    throw 'Unexpected workstation task action. No task was changed.'
}
$owner = $task.Principal.UserId
$prior = Export-ScheduledTask -TaskName $task.TaskName
$backup = Join-Path $PSScriptRoot ('workstation-private\before-boot-' + (Get-Date -Format yyyyMMdd-HHmmss) + '.xml')
[IO.File]::WriteAllText($backup, $prior, [Text.Encoding]::Unicode)
$principal = New-ScheduledTaskPrincipal -UserId $owner -LogonType S4U -RunLevel Limited
$triggers = @($task.Triggers | Where-Object { $_.CimClass.CimClassName -ne 'MSFT_TaskBootTrigger' })
$triggers += New-ScheduledTaskTrigger -AtStartup
Set-ScheduledTask -TaskName $task.TaskName -Principal $principal -Trigger $triggers | Out-Null
$saved = Get-ScheduledTask -TaskName $task.TaskName
if ($saved.Principal.LogonType -ne 'S4U' -or $saved.Principal.RunLevel -ne 'Limited' -or
    'MSFT_TaskBootTrigger' -notin @($saved.Triggers | ForEach-Object { $_.CimClass.CimClassName })) {
    Register-ScheduledTask -TaskName $task.TaskName -Xml $prior -Force | Out-Null
    throw 'Startup validation failed. Original task restored.'
}
Write-Output 'Pre-login startup registered under the limited workstation user.'
