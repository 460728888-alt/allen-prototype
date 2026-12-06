$ErrorActionPreference = 'Stop'
$node = Join-Path $PSScriptRoot 'runtime/node-v22.22.0-win-x64/node.exe'
$server = Join-Path $PSScriptRoot 'workstation-server.mjs'
$jobScript = Join-Path $PSScriptRoot 'workstation-job.ps1'
$launcher = Join-Path $PSScriptRoot 'open-workstation.ps1'
$powershell = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
$serverAction = New-ScheduledTaskAction -Execute $node -Argument ('"' + $server + '"') -WorkingDirectory $PSScriptRoot
$installed = Get-ScheduledTask -TaskName 'Allen Workstation' -ErrorAction SilentlyContinue
$bootTriggers = @($installed.Triggers | Where-Object { $_ -and $_.CimClass.CimClassName -eq 'MSFT_TaskBootTrigger' })
$serverPrincipal = $principal
if ($bootTriggers.Count) {
    if ($installed.Principal.LogonType -ne 'S4U' -or $installed.Principal.RunLevel -ne 'Limited') { throw 'Review the existing startup task principal.' }
    $serverPrincipal = $installed.Principal
}
$serverTriggers = @((New-ScheduledTaskTrigger -AtLogOn -User $user)) + $bootTriggers
Register-ScheduledTask -TaskName 'Allen Workstation' -Action $serverAction -Trigger $serverTriggers -Settings $settings -Principal $serverPrincipal -Force
$watchdogAction = New-ScheduledTaskAction -Execute $powershell -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + (Join-Path $PSScriptRoot 'workstation-watchdog.ps1') + '"') -WorkingDirectory $PSScriptRoot
$watchdogTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName 'Allen Watchdog' -Action $watchdogAction -Trigger $watchdogTrigger -Settings $settings -Principal $principal -Force

function Get-LocalTime([string]$Time) {
    $date = [DateTime]::ParseExact((Get-Date -Format 'yyyy-MM-dd') + ' ' + $Time, 'yyyy-MM-dd HH:mm', [Globalization.CultureInfo]::InvariantCulture)
    [TimeZoneInfo]::ConvertTime($date, [TimeZoneInfo]::FindSystemTimeZoneById('China Standard Time'), [TimeZoneInfo]::Local)
}
foreach ($job in 'Market','News','Backup','Model Audit') {
    $action = New-ScheduledTaskAction -Execute $powershell -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $jobScript + '" -Job "' + $job + '"') -WorkingDirectory $PSScriptRoot
    $triggers = switch ($job) {
        'Market' { New-ScheduledTaskTrigger -AtLogOn -User $user; foreach ($time in '15:10','15:27','16:13') { New-ScheduledTaskTrigger -Daily -At (Get-LocalTime $time) } }
        'News' { New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 10) }
        'Backup' { New-ScheduledTaskTrigger -Daily -At (Get-LocalTime '21:30') }
        'Model Audit' { New-ScheduledTaskTrigger -Daily -At (Get-LocalTime '17:10') }
    }
    Register-ScheduledTask -TaskName "Allen $job" -Action $action -Trigger $triggers -Settings $settings -Principal $principal -Force
}

$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $desktop 'Allen A-Share Workstation.lnk'))
$shortcut.TargetPath = $powershell
$shortcut.Arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $launcher + '"'
$shortcut.WorkingDirectory = $PSScriptRoot
$shortcut.Save()
& (Join-Path $PSScriptRoot 'register-entry-alerts.ps1')
