#Requires -Version 5.1
<#
.SYNOPSIS
  檢查 AGL-Web-Portal 自動啟動的狀態（工作排程器＋port＋健康檢查＋最近 log）。

.PARAMETER Start
  順便「立刻啟動一次」工作（不用等登入／開機）。

.EXAMPLE
  npm run autostart:status

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\autostart\status-autostart.ps1 -Start
#>
[CmdletBinding()]
param(
  [string]$TaskName = 'AGL-Web-Portal Server',
  [int]$Port = 3000,
  [switch]$Start
)

$ErrorActionPreference = 'Continue'

$Root   = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$LogDir = Join-Path $Root 'data\logs'
function Write-Head { param([string]$T) Write-Host ''; Write-Host $T -ForegroundColor Cyan }

if ($Start) {
  $started = $false
  try {
    $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop
    if ($t) {
      Start-ScheduledTask -TaskName $TaskName
      $started = $true
      Write-Host ("已要求啟動工作「{0}」，等 5 秒…" -f $TaskName)
    }
  } catch {
    Write-Host ("無法直接啟動工作（{0}）" -f $_.Exception.Message) -ForegroundColor Yellow
  }

  if (-not $started) {
    # 工作可能是 SYSTEM 身分（需要管理員才能啟動）→ 退回「用目前使用者直接開一份」
    Write-Host '改用目前使用者直接啟動啟動器（背景執行）…' -ForegroundColor DarkGray
    Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList @(
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', (Join-Path $PSScriptRoot 'start-server.ps1'), '-Port', "$Port"
    ) | Out-Null
    Start-Sleep -Seconds 6
  }
}

Write-Head '工作排程器'
$task = $null
$taskError = $null
try {
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop
} catch {
  $taskError = $_.Exception.Message
}

if (-not $task) {
  Write-Host ("  查不到「{0}」" -f $TaskName) -ForegroundColor Yellow
  if ($taskError -match 'Access is denied|拒絕存取') {
    Write-Host '  （這個工作可能以 SYSTEM 身分註冊 → 讀取工作狀態需要「系統管理員」權限；' -ForegroundColor DarkGray
    Write-Host '    伺服器是否正常請看下面的 Port 與健康檢查。）' -ForegroundColor DarkGray
  } else {
    Write-Host '  → npm run autostart:install' -ForegroundColor DarkGray
  }
} else {
  $info = Get-ScheduledTaskInfo -TaskName $TaskName
  $stateText = switch ($task.State.ToString()) {
    'Ready'    { 'Ready（等待觸發）' }
    'Running'  { 'Running（伺服器在跑）' }
    'Disabled' { 'Disabled（被停用）' }
    default    { $task.State.ToString() }
  }
  Write-Host ("  名稱      : {0}" -f $task.TaskName)
  Write-Host ("  狀態      : {0}" -f $stateText)
  Write-Host ("  執行身分  : {0}" -f $task.Principal.UserId)
  Write-Host ("  觸發      : {0}" -f (($task.Triggers | ForEach-Object { $_.CimClass.CimClassName }) -join ', '))
  Write-Host ("  上次執行  : {0}（結果 {1}）" -f $info.LastRunTime, $info.LastTaskResult)
  Write-Host ("  下次執行  : {0}" -f $info.NextRunTime)
  Write-Host ("  執行時間限制: {0}（PT0S／空白＝無限制）" -f $task.Settings.ExecutionTimeLimit)
}

Write-Head '啟動資料夾捷徑'
$shortcutVbs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\AGL-Web-Portal Server.vbs'
if (Test-Path $shortcutVbs) {
  Write-Host ("  已安裝：{0}" -f $shortcutVbs) -ForegroundColor Green
} else {
  Write-Host '  無' -ForegroundColor DarkGray
}

Write-Head ("Port {0}" -f $Port)
$conn = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
if (-not $conn) {
  Write-Host '  沒有程式在監聽（伺服器目前沒起來）' -ForegroundColor Yellow
} else {
  foreach ($c in $conn) {
    $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
    Write-Host ("  {0}:{1} ← PID {2} ({3})  啟動於 {4}" -f $c.LocalAddress, $c.LocalPort, $c.OwningProcess,
      ($(if ($p) { $p.ProcessName } else { '?' })), ($(if ($p) { $p.StartTime } else { '?' })))
  }
}

Write-Head '健康檢查 /api/app-info'
try {
  $h = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/api/app-info" -f $Port) -TimeoutSec 6
  Write-Host ("  OK  版本 {0} ｜ commit {1} ｜ 更新 {2}" -f $h.version, $h.lastCommitShort, $h.lastUpdated) -ForegroundColor Green
  Write-Host ("  網址 http://127.0.0.1:{0}" -f $Port)
} catch {
  Write-Host ("  失敗：{0}" -f $_.Exception.Message) -ForegroundColor Red
}

Write-Head '最近 log（data\logs）'
if (-not (Test-Path $LogDir)) {
  Write-Host '  還沒有 log（伺服器尚未由啟動器開過）'
} else {
  $latest = Get-ChildItem -Path $LogDir -File -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $latest) {
    Write-Host '  沒有 log 檔'
  } else {
    Write-Host ("  {0}（{1:yyyy-MM-dd HH:mm:ss}）最後 12 行：" -f $latest.Name, $latest.LastWriteTime) -ForegroundColor DarkGray
    Get-Content -Path $latest.FullName -Tail 12 -Encoding UTF8 | ForEach-Object { Write-Host ("    " + $_) }
  }
}

Write-Host ''
