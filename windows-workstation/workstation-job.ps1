param([Parameter(Mandatory)][ValidateSet('Market','News','Backup')][string]$Job)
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

Push-Location $site
try {
switch ($Job) {
    'Market' {
        $calendar = (& $node --input-type=module -e "import {loadMarketCalendar} from './lib/market-calendar.js'; console.log(JSON.stringify(loadMarketCalendar()))") | ConvertFrom-Json
        if (!$calendar -or $date -lt $calendar.validFrom -or $date -gt $calendar.validThrough) {
            throw "Exchange calendar does not cover $date."
        }
        $expectation = (& $node --input-type=module -e "import {calendarExpectation} from './lib/data-contract.js'; import {loadMarketCalendar} from './lib/market-calendar.js'; const result=calendarExpectation(loadMarketCalendar()); console.log(JSON.stringify({verified:result.verified, expected:result.expected}))") | ConvertFrom-Json
        if (!$expectation.verified -or !$expectation.expected) { throw "No verified completed exchange session." }
        $ready = (& $node scripts/market-refresh-readiness.mjs) -replace '^PUBLIC_REFRESH_READINESS=', '' | ConvertFrom-Json
        if (!$ready -or ($ready.expected -and $ready.expected -ne $expectation.expected) -or (!$ready.needed -and !$ready.expected)) { throw "Market readiness does not match the verified exchange calendar." }
        $failures = @()
        if ($ready.needed) {
            foreach ($script in 'refresh-market','refresh-research','build-opportunities') {
                try { Invoke-Build $script } catch { $failures += $_ }
            }
            if (!$failures.Count) {
                try { Invoke-Build build-forward-study } catch { $failures += $_ }
            }
        }
        $env:UNIVERSE_NEWS_FILE = Join-Path $site 'data/local-news.json'
        if (!(Test-Path $env:UNIVERSE_NEWS_FILE)) { Remove-Item Env:UNIVERSE_NEWS_FILE }
        foreach ($script in 'build-buy-reminders','build-universe') {
            try { Invoke-Build $script } catch { $failures += $_ }
        }
        if ($failures.Count) { throw ($failures -join [Environment]::NewLine) }
    }
    'News' {
        $feed = Join-Path $site 'data/local-news.json'
        $priorities = Join-Path $state 'public-news-priorities.json'
        try { Invoke-Build live-news-priorities @($priorities, $feed) }
        catch { Set-Content -LiteralPath $priorities -Value '[]' -Encoding ascii }
        Invoke-Build collect-live-news @($feed, $feed, $priorities)
        Invoke-Build build-reminder-notices @($feed, (Join-Path $site 'data/local-buy-review-notices.json'))
        if ((Get-Content -LiteralPath $feed -Raw | ConvertFrom-Json).state -eq 'failed') {
            throw "Official disclosure acquisition failed. See $log."
        }
    }
    'Backup' {
        $folder = Join-Path $state 'backups'
        $null = New-Item -ItemType Directory -Force -Path $folder
        $archive = Join-Path $folder ($china.ToString('yyyy-MM-dd_HHmmss') + '.zip')
        $inputs = @((Join-Path $site 'data'))
        $personal = Join-Path $state 'browser-exports'
        if (Test-Path $personal) { $inputs += $personal }
        $audits = Join-Path $state 'model-audits'
        if (Test-Path $audits) { $inputs += $audits }
        Compress-Archive -LiteralPath $inputs -DestinationPath $archive
        Get-FileHash -LiteralPath $archive -Algorithm SHA256 | Out-String | Set-Content -LiteralPath "$archive.sha256.txt"
        Get-Item -LiteralPath $archive | Select-Object Name,Length | Out-String | Add-Content -LiteralPath $log -Encoding utf8
    }
}
} finally {
    Pop-Location
}
