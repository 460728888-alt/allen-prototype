$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$message = [Console]::In.ReadToEnd() | ConvertFrom-Json
$expires = [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$message.expires)
if ($expires -le [DateTimeOffset]::UtcNow -or $message.tag -notmatch '^[0-9a-f]{16}$') { throw 'Expired or invalid notice' }
$null = [Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]
$null = [Windows.UI.Notifications.ToastNotification,Windows.UI.Notifications,ContentType=WindowsRuntime]
$null = [Windows.UI.Notifications.ToastNotifier,Windows.UI.Notifications,ContentType=WindowsRuntime]
$null = [Windows.UI.Notifications.NotificationSetting,Windows.UI.Notifications,ContentType=WindowsRuntime]
$null = [Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app)
$globalSetting = (Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\PushNotifications' -ErrorAction SilentlyContinue).ToastEnabled
if ($globalSetting -eq 0 -or ($null -ne $notifier.Setting -and [int]$notifier.Setting -ne 0)) { Write-Output 'MUTED'; exit 0 }
$doc = [Windows.Data.Xml.Dom.XmlDocument]::new()
$doc.LoadXml('<toast activationType="protocol" launch="http://127.0.0.1:8765/"><visual><binding template="ToastGeneric"><text></text><text></text></binding></visual></toast>')
$lines = $doc.GetElementsByTagName('text')
$null = $lines.Item(0).AppendChild($doc.CreateTextNode([string]$message.title))
$null = $lines.Item(1).AppendChild($doc.CreateTextNode([string]$message.body))
$toast = [Windows.UI.Notifications.ToastNotification]::new($doc)
$toast.Tag = $message.tag
$toast.Group = 'AllenEntry'
$toast.ExpirationTime = $expires
$notifier.Show($toast)
Write-Output 'SUBMITTED'
