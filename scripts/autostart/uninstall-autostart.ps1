#Requires -Version 5.1
<#
.SYNOPSIS
  移除 AGL-Web-Portal 的「開機／登入自動啟動」（工作排程器 ＋ 啟動資料夾捷徑）。
  不會關掉目前正在跑的伺服器。

.EXAMPLE
  npm run autostart:uninstall
#>
[CmdletBinding()]
param(
  [string]$TaskName = 'AGL-Web-Portal Server'
)

$ErrorActionPreference = 'Continue'

$StartupDir  = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
$ShortcutVbs = Join-Path $StartupDir 'AGL-Web-Portal Server.vbs'

$removed = 0

$task = $null
try {
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop
} catch {
  if ($_.Exception.Message -notmatch 'Access is denied|拒絕存取') {
    Write-Host ("查詢工作失敗：{0}" -f $_.Exception.Message) -ForegroundColor Red
  }
}

if (-not $task) {
  Write-Host '沒有找到任何自動啟動設定（本來就沒安裝）。' -ForegroundColor Yellow
} else {
  try {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host ("已移除工作排程器工作：{0}" -f $TaskName) -ForegroundColor Green
    $removed++
  } catch {
    Write-Host ("移除工作排程器工作失敗：{0}" -f $_.Exception.Message) -ForegroundColor Red
    Write-Host '  如果是 SYSTEM（-AtStartup）模式的工作，請用「系統管理員身分」再執行一次。' -ForegroundColor Yellow
  }
}

if (Test-Path $ShortcutVbs) {
  try {
    Remove-Item -Path $ShortcutVbs -Force
    Write-Host ("已移除啟動資料夾捷徑：{0}" -f $ShortcutVbs) -ForegroundColor Green
    $removed++
  } catch {
    Write-Host ("移除捷徑失敗：{0}" -f $_.Exception.Message) -ForegroundColor Red
  }
}

if ($removed -eq 0) {
  Write-Host '沒有找到任何自動啟動設定（本來就沒安裝）。' -ForegroundColor Yellow
} else {
  Write-Host '提醒：目前正在跑的 node 不會被關掉；要關請自己結束該行程（或重開機）。'
}
