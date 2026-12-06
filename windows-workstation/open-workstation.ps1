$ErrorActionPreference = 'Stop'
$node = Join-Path $PSScriptRoot 'runtime/node-v22.22.0-win-x64/node.exe'
$server = Join-Path $PSScriptRoot 'workstation-server.mjs'
try { $null = Invoke-WebRequest http://127.0.0.1:8765/ -UseBasicParsing -TimeoutSec 2 }
catch {
    $task = Get-ScheduledTask -TaskName 'Allen Workstation' -ErrorAction SilentlyContinue
    if ($task) {
        if ($task.State -ne 'Running') { Start-ScheduledTask -InputObject $task }
    } else {
        Start-Process -FilePath $node -ArgumentList ('"' + $server + '"') -WindowStyle Hidden
    }
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        try { $null = Invoke-WebRequest http://127.0.0.1:8765/ -UseBasicParsing -TimeoutSec 2; break }
        catch { Start-Sleep -Milliseconds 300 }
    }
    $null = Invoke-WebRequest http://127.0.0.1:8765/ -UseBasicParsing -TimeoutSec 2
}
Start-Process 'http://127.0.0.1:8765/'
