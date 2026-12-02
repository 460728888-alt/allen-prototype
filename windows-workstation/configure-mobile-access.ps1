#Requires -RunAsAdministrator
$ErrorActionPreference = 'Stop'
$cli = Join-Path $env:ProgramFiles 'Tailscale/tailscale.exe'
if (!(Test-Path -LiteralPath $cli)) { throw 'Tailscale is not installed.' }

$status = & $cli status --json | ConvertFrom-Json
if ($status.BackendState -ne 'Running') { throw 'Join your private Tailscale network before enabling Serve.' }
$device = $status.Self.DNSName.TrimEnd('.')
if ($device -notmatch '^[a-z0-9.-]+\.ts\.net$') { throw 'Tailscale did not supply a valid device DNS name.' }
$owner = $status.User.PSObject.Properties[[string]$status.Self.UserID].Value.LoginName
if (!$owner) { throw 'Tailscale did not identify the signed-in device owner.' }
$settings = & $cli serve status --json | ConvertFrom-Json
if ($settings.AllowFunnel -and ($settings.AllowFunnel.PSObject.Properties.Value -contains $true)) {
    throw 'This device already has Tailscale Funnel enabled. Review the existing configuration first.'
}
$state = Join-Path $PSScriptRoot 'workstation-private'
$null = New-Item -ItemType Directory -Path $state -Force
$config = @{host=$device;login=$owner} | ConvertTo-Json -Compress
[IO.File]::WriteAllText((Join-Path $state 'tailscale-access.json'), $config, [Text.UTF8Encoding]::new($false))
Stop-ScheduledTask -TaskName 'Allen Workstation'
Start-ScheduledTask -TaskName 'Allen Workstation'
& $cli serve --bg --https=443 http://127.0.0.1:8765
if ($LASTEXITCODE) { throw 'Tailscale Serve reported an error. Review its output.' }
Write-Output "https://$device/"
