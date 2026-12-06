$ErrorActionPreference = 'Stop'
$node = Join-Path $PSScriptRoot 'runtime\node-v22.22.0-win-x64\node.exe'
$script = Join-Path $PSScriptRoot 'workstation-entry-alerts.mjs'
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 3)
$action = New-ScheduledTaskAction -Execute $node -Argument ('--disable-warning=ExperimentalWarning "'+$script+'" --desktop') -WorkingDirectory $PSScriptRoot
$start = (Get-Date).Date.AddHours((Get-Date).Hour).AddMinutes((Get-Date).Minute + 1).AddSeconds(8)
$trigger = New-ScheduledTaskTrigger -Once -At $start -RepetitionInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName 'Allen Entry Alerts' -Action $action -Settings $settings -Principal $principal -Trigger $trigger -Force | Out-Null
Start-ScheduledTask -TaskName 'Allen Entry Alerts'
