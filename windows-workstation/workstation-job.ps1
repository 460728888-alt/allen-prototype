param([Parameter(Mandatory)][ValidateSet('Market','News','Backup','Model Audit')][string]$Job)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$node = Join-Path $root 'runtime/node-v22.22.0-win-x64/node.exe'
$site = Join-Path $root 'allen-prototype/allen-prototype-main'
$state = Join-Path $root 'workstation-private'
$logDirectory = Join-Path $state 'logs'
$null = New-Item -ItemType Directory -Force -Path $logDirectory
$china = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTimeOffset]::UtcNow, 'China Standard Time')
$date = $china.ToString('yyyy-MM-dd')
$log = Join-Path $logDirectory "$date-$Job.utf8.log"
Remove-Item Env:DATABASE_URL,Env:GITHUB_OUTPUT,Env:GITHUB_SHA -ErrorAction SilentlyContinue

function Invoke-Build([string]$Script, [string[]]$Arguments = @()) {
    & $node "scripts/$Script.mjs" @Arguments 2>&1 | Out-File -LiteralPath $log -Append -Encoding utf8
    if ($LASTEXITCODE) { throw "$Script failed with exit code $LASTEXITCODE. See $log." }
}

$python = Join-Path $root 'runtime/ml/Scripts/python.exe'
$env:PYTHONIOENCODING = 'utf-8'
$workingSite = $site
if ($Job -eq 'News') {
    $workingSite = & $python (Join-Path $root 'workstation_data.py')
    if ($LASTEXITCODE -or !(Test-Path -LiteralPath $workingSite -PathType Container)) { throw 'Active release unavailable.' }
}
Push-Location -LiteralPath $workingSite
try {
switch ($Job) {
    'Market' {
        & $python (Join-Path $root 'workstation-market.py') 2>&1 | Out-File -LiteralPath $log -Append -Encoding utf8
        if ($LASTEXITCODE) { throw "Market publication failed. See $log." }
        $auditTask = Get-ScheduledTask -TaskName 'Allen Model Audit' -ErrorAction SilentlyContinue
        if ($auditTask) { Start-ScheduledTask -InputObject $auditTask }
    }
    'News' {
        & $node (Join-Path $root 'workstation-watch.mjs') --news 2>&1 | Out-File -LiteralPath $log -Append -Encoding utf8
        if ($LASTEXITCODE) { 'Watchlist issuer check unavailable.' | Out-File -LiteralPath $log -Append -Encoding utf8 }
        $feed = Join-Path $site 'data/local-news.json'
        $priorities = Join-Path $state 'public-news-priorities.json'
        try { Invoke-Build live-news-priorities @($priorities, $feed) }
        catch { Set-Content -LiteralPath $priorities -Value '[]' -Encoding ascii }
        Invoke-Build collect-live-news @($feed, $feed, $priorities)
        Invoke-Build build-reminder-notices @($feed, (Join-Path $site 'data/local-buy-review-notices.json'))
        $credential = Join-Path $state 'reminder-publisher.dpapi'
        $publishResult = 0
        if (Test-Path -LiteralPath $credential) {
            $secure = $null
            try {
                $secure = Get-Content -Raw -LiteralPath $credential | ConvertTo-SecureString
                $env:ALLEN_REMINDER_GITHUB_TOKEN = [Net.NetworkCredential]::new('', $secure).Password
                & $node (Join-Path $root 'workstation-reminder-status.mjs') --publish 2>&1 | Out-File -LiteralPath $log -Append -Encoding utf8
                $publishResult = $LASTEXITCODE
            } catch {
                $publishResult = 1
                'Local public reminder publisher failed.' | Out-File -LiteralPath $log -Append -Encoding utf8
            } finally {
                Remove-Item Env:ALLEN_REMINDER_GITHUB_TOKEN -ErrorAction SilentlyContinue
                if ($secure) { $secure.Dispose() }
            }
        }
        & $node (Join-Path $root 'workstation-reminder-status.mjs') 2>&1 | Out-File -LiteralPath $log -Append -Encoding utf8
        if ($LASTEXITCODE) { throw 'Public reminder status check failed.' }
        if ($publishResult) { throw 'Public reminder publication failed.' }
        if ((Get-Content -LiteralPath $feed -Raw | ConvertFrom-Json).state -eq 'failed') {
            throw "Official disclosure acquisition failed. See $log."
        }
    }
    'Backup' {
        & $python (Join-Path $root 'workstation-backup.py') 2>&1 | Out-File -LiteralPath $log -Append -Encoding utf8
        if ($LASTEXITCODE) { throw "Backup or restore verification failed. See $log." }
    }
    'Model Audit' {
        & $python (Join-Path $root 'workstation-model-audit.py') 2>&1 | Out-File -LiteralPath $log -Append -Encoding utf8
        if ($LASTEXITCODE) { throw "Model audit failed. See $log." }
    }
}
} finally {
    Pop-Location
}
