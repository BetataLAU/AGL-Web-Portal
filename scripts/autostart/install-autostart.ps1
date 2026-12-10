#Requires -Version 5.1
<#
.SYNOPSIS
  讓 AGL-Web-Portal 在 Windows 開機／登入後自動啟動（重開機、Windows Update 之後網站會自己回來）。

.DESCRIPTION
  三種安裝方式，都呼叫同一支 `start-server.ps1`（重複啟動會自動跳過，不會搶 port）：

  | 參數            | 觸發時機        | 需要管理員 | 適合 |
  |-----------------|-----------------|-----------|------|
  | （預設）        | 目前使用者登入後 | 否（若被系統拒絕會自動改用資料夾模式） | 一般使用 |
  | -StartupFolder  | 目前使用者登入後 | 否        | 工作排程器被系統政策鎖住時的備援 |
  | -AtStartup      | 開機（免登入）   | **是**     | 24 小時伺服器、Windows Update 自動重開機 |

  預設模式會先嘗試註冊「工作排程器」的登入觸發工作；如果系統不允許（Access denied），
  自動退回「啟動資料夾捷徑」。兩種方式都不需要密碼。

.PARAMETER AtStartup
  註冊「開機時」（SYSTEM 身分）的工作，重開機後**不必登入**就開始服務。需要系統管理員權限。

.PARAMETER StartupFolder
  只在「啟動資料夾」放一個隱藏捷徑（登入時啟動），不碰工作排程器。

.PARAMETER Port
  要監聽的 port，預設 3000。

.PARAMETER BindHost
  綁定位址，預設 0.0.0.0（區網也連得到）。只想本機用請給 127.0.0.1。

.PARAMETER TaskName
  工作排程器的工作名稱，預設「AGL-Web-Portal Server」。

.EXAMPLE
  npm run autostart:install

.EXAMPLE
  # 以系統管理員身分開啟 PowerShell 後（重開機免登入就啟動）：
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\autostart\install-autostart.ps1 -AtStartup
#>
[CmdletBinding()]
param(
  [switch]$AtStartup,
  [switch]$StartupFolder,
  [int]$Port = 3000,
  [string]$BindHost = '0.0.0.0',
  [string]$TaskName = 'AGL-Web-Portal Server'
)

$ErrorActionPreference = 'Stop'

$Root     = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$Launcher = Join-Path $PSScriptRoot 'start-server.ps1'
$PsExe    = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

$StartupDir  = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
$ShortcutVbs = Join-Path $StartupDir 'AGL-Web-Portal Server.vbs'

if (-not (Test-Path $Launcher)) { throw "找不到啟動器：$Launcher" }

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)

if ($AtStartup -and -not $isAdmin) {
  Write-Host ''
  Write-Host '這個模式需要「系統管理員」權限（要以 SYSTEM 身分在開機時執行、且不用登入）。' -ForegroundColor Yellow
  Write-Host ''
  Write-Host '請用「以系統管理員身分執行」開啟 PowerShell，然後執行：' -ForegroundColor Cyan
  Write-Host ("  powershell -NoProfile -ExecutionPolicy Bypass -File `"{0}`" -AtStartup" -f $Launcher)
  Write-Host ''
  Write-Host '（不加 -AtStartup 的話，現在這個權限就能安裝「登入時啟動」。）' -ForegroundColor DarkGray
  exit 1
}

# ======================================================================
# 啟動資料夾（登入時啟動；不需要管理員）
# ======================================================================
function Install-StartupFolder {
  if (-not (Test-Path $StartupDir)) { New-Item -ItemType Directory -Force -Path $StartupDir | Out-Null }

  # 用 VBS 啟動可以完全沒有黑色視窗閃一下（.cmd 會閃）
  $cmd = 'powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -Port {1} -BindHost {2}' -f $Launcher, $Port, $BindHost
  $vbs = @(
    "' AGL-Web-Portal - start server at logon (created by scripts/autostart/install-autostart.ps1)",
    'Set sh = CreateObject("WScript.Shell")',
    ('sh.CurrentDirectory = "{0}"' -f $Root),
    ('sh.Run "{0}", 0, False' -f ($cmd -replace '"', '""'))
  ) -join "`r`n"

  [IO.File]::WriteAllText($ShortcutVbs, $vbs, [Text.Encoding]::ASCII)
  Write-Host ("已安裝啟動資料夾捷徑：{0}" -f $ShortcutVbs) -ForegroundColor Green
}

function Remove-StartupFolder {
  if (Test-Path $ShortcutVbs) {
    Remove-Item -Path $ShortcutVbs -Force
    Write-Host ("已移除啟動資料夾捷徑：{0}" -f $ShortcutVbs) -ForegroundColor Green
  }
}

# ======================================================================
# 工作排程器
# ======================================================================
function Install-ScheduledTask {
  # 先移除同名工作（改用另一種模式時不會留下兩份）
  $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($existing) {
    Write-Host ("移除既有的工作「{0}」" -f $TaskName)
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  }

  $argString = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -Port {1} -BindHost {2}' -f $Launcher, $Port, $BindHost
  $action = New-ScheduledTaskAction -Execute $PsExe -Argument $argString -WorkingDirectory $Root

  if ($AtStartup) {
    $trigger = New-ScheduledTaskTrigger -AtStartup
  } else {
    $trigger = New-ScheduledTaskTrigger -AtLogOn
  }
  $trigger.Delay = 'PT30S'   # 等網路／磁碟就緒

  # 每 10 分鐘檢查一次（工作實例還在跑時，MultipleInstances=IgnoreNew 會直接跳過）
  try {
    $repClass = Get-CimClass -ClassName MSFT_TaskRepetitionPattern -Namespace Root/Microsoft/Windows/TaskScheduler
    $rep = New-CimInstance -CimClass $repClass -ClientOnly
    $rep.Interval = 'PT10M'
    $trigger.Repetition = $rep
  } catch {
    Write-Host ("（略過重複觸發設定：{0}）" -f $_.Exception.Message) -ForegroundColor DarkGray
  }

  $settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1)
  $settings.DisallowStartIfOnBatteries = $false
  $settings.StopIfGoingOnBatteries = $false

  $description = 'AGL-Web-Portal：開機／登入後自動啟動 node server.js（http://127.0.0.1:{0}）。由 scripts/autostart/install-autostart.ps1 建立。' -f $Port

  if ($AtStartup) {
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
      -Description $description -User 'SYSTEM' -RunLevel Highest -Force | Out-Null
    Write-Host ("已註冊工作排程器（開機時 / SYSTEM）：{0}" -f $TaskName) -ForegroundColor Green
  } else {
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
      -Description $description -RunLevel Limited -Force | Out-Null
    Write-Host ("已註冊工作排程器（登入時 / 目前使用者）：{0}" -f $TaskName) -ForegroundColor Green
  }
}

# ======================================================================
# 主流程
# ======================================================================
$modeText = ''

if ($StartupFolder) {
  Install-StartupFolder
  $modeText = '啟動資料夾（登入時啟動）'
}
else {
  try {
    Install-ScheduledTask
    $modeText = if ($AtStartup) { '工作排程器（開機時啟動，免登入）' } else { '工作排程器（登入時啟動）' }
    # 兩種機制不要同時生效，避免重複啟動
    Remove-StartupFolder
  } catch {
    if ($AtStartup) { throw }   # SYSTEM 模式失敗就直接報錯，不偷偷降級
    Write-Host ''
    Write-Host ("工作排程器註冊被系統拒絕（{0}）。" -f $_.Exception.Message) -ForegroundColor Yellow
    Write-Host '改用「啟動資料夾」方式（一樣是登入時啟動，不需要管理員）：' -ForegroundColor Yellow
    Install-StartupFolder
    $modeText = '啟動資料夾（登入時啟動）'
  }
}

# ===== 顯示結果 =====
Write-Host ''
Write-Host '自動啟動設定：' -ForegroundColor Cyan
Write-Host ("  方式      : {0}" -f $modeText)
Write-Host ("  port      : {0}（{1}）" -f $Port, $BindHost)
Write-Host ("  啟動器    : {0}" -f $Launcher)
Write-Host ("  log       : {0}" -f (Join-Path $Root 'data\logs'))

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) {
  $info = Get-ScheduledTaskInfo -TaskName $TaskName
  Write-Host ("  執行身分  : {0}" -f $task.Principal.UserId)
  Write-Host ("  下次執行  : {0}" -f $info.NextRunTime)
}
if (Test-Path $ShortcutVbs) {
  Write-Host ("  捷徑      : {0}" -f $ShortcutVbs)
}


Write-Host ''
Write-Host '常用指令：' -ForegroundColor Cyan
Write-Host '  npm run autostart:status     # 看工作狀態／port／健康檢查／最近 log'
Write-Host '  npm run autostart:uninstall  # 移除自動啟動（不會關掉正在跑的伺服器）'
if (-not $AtStartup) {
  Write-Host ''
  Write-Host '想「重開機不必登入」就啟動？用系統管理員身分執行：' -ForegroundColor DarkGray
  Write-Host ("  powershell -NoProfile -ExecutionPolicy Bypass -File `"{0}`" -AtStartup" -f $Launcher) -ForegroundColor DarkGray
}
Write-Host ''
