$ErrorActionPreference = 'Stop'
$folder = Join-Path $PSScriptRoot 'workstation-private'
$file = Join-Path $folder 'reminder-publisher.dpapi'
if (Test-Path -LiteralPath $file) { throw 'A publisher credential is already configured.' }
$token = Read-Host -AsSecureString 'GitHub fine-grained token for allen-prototype (Contents read/write)'
if ($token.Length -eq 0) { throw 'No credential supplied.' }
$encrypted = ConvertFrom-SecureString $token
[IO.File]::WriteAllText($file, $encrypted, [Text.Encoding]::ASCII)
Start-ScheduledTask -TaskName 'Allen News'
