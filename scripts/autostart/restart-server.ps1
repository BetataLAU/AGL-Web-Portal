#Requires -Version 5.1
<#
.SYNOPSIS
  安全地重新啟動 AGL-Web-Portal 伺服器（改完程式碼後讓它生效）。

.DESCRIPTION
  設計原則：**永遠可以重啟，而且時間有上限**。
  不會因為「有人在操作」而無限期延後（100 個使用者輪流操作時，那種設計會變成一整小時都不能更新）。

  重啟過程會做三件有界的事：

    ① 進行中的請求：停止接受新連線，等它們回完（最多 20 秒）
    ② 背景工作（Shipper Role 正在產 PDF／Excel）：先等它自己做完（預設 30 秒）
       等不到就主動中止 → 工作標記為「中斷」，前端會明確告知「請重新執行」，
       而且 Report 範本不會壞（工作是在暫存副本上做，成功才回寫）
    ③ 最近有寫入的使用者：只列出來告知，**不阻擋**（沒送出的畫面資料本來就不會消失）

  重啟方式本身免管理員：在 data\logs\.restart-request 寫觸發檔，伺服器自己排空後結束，
  常駐啟動器 5 秒後用新程式碼重新拉起（不需要 UAC）。觸發檔會帶 port，
  同機多實例（3000 ＋ 測試 port）不會互相誤觸。

.PARAMETER Force
  不等背景工作，立即中斷（工作會標記為可重跑）。

.PARAMETER WaitJobs
  等背景工作做完才重啟（不設上限；只有你確定要「等它完成」時才用）。

.EXAMPLE
  npm run restart

.EXAMPLE
  npm run restart:force
#>
[CmdletBinding()]
param(
  [string]$TaskName = 'AGL-Web-Portal Server',
  [int]$Port = 3000,
  [switch]$Force,
  [switch]$WaitJobs,
  [switch]$ForceElevated
)

$ErrorActionPreference = 'Continue'

$Root       = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$LogDir     = Join-Path $Root 'data\logs'
$FlagFile   = Join-Path $LogDir '.restart-request'
$ResultFile = Join-Path $LogDir '.restart-result.json'
$Launcher   = Join-Path $PSScriptRoot 'start-server.ps1'

function Write-Step { param([string]$T) Write-Host ''; Write-Host $T -ForegroundColor Cyan }
function Get-ListenerPid {
  $c = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { return $c.OwningProcess }
  return $null
}
function Test-Health {
  try { return Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/api/app-info" -f $Port) -TimeoutSec 5 }
  catch { return $null }
}

# ======================================================================
# 1) 免管理員：寫觸發檔，讓伺服器「排空 → 自己結束」
# ======================================================================
$beforePid = Get-ListenerPid
if (-not $ForceElevated) {
  Write-Step ("1) 安全重啟（port {0}）" -f $Port)
  if (-not $beforePid) {
    Write-Host '  目前沒有程式在監聽 → 跳過，改走「啟動」流程。' -ForegroundColor DarkGray
  } else {
    if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Force -Path $LogDir | Out-Null }
    Remove-Item -Path $ResultFile -Force -ErrorAction SilentlyContinue

    # 觸發檔一定要帶 port（同機可能同時有 3000 正式 ＋ 其他測試 port）
    # jobGraceMs：給背景工作的寬限時間。-Force → 0（立刻中斷）；-WaitJobs → 600000（10 分鐘上限）
    $grace = 30000
    if ($Force) { $grace = 0 }
    elseif ($WaitJobs) { $grace = 600000 }
    $payload = '{"force":' + $(if ($Force) { 'true' } else { 'false' }) + ',"port":' + $Port + ',"jobGraceMs":' + $grace + '}'
    Set-Content -Path $FlagFile -Value $payload -Encoding ASCII

    Write-Host ("  已送出重啟要求（目前 PID {0}）…" -f $beforePid)
    if ($WaitJobs) { Write-Host '  會等背景工作做完才重啟（可能較久）' -ForegroundColor DarkGray }
    elseif ($Force) { Write-Host '  背景工作會被立即中斷（會標記為可重跑）' -ForegroundColor DarkGray }

    $blocked = $null
    $ok = $false
    # 最多等 90 秒（背景工作寬限 30 秒 ＋ 排空 20 秒 ＋ 啟動器 5 秒 ＋ 起服務）
    for ($i = 0; $i -lt 180; $i++) {
      Start-Sleep -Milliseconds 500

      if (Test-Path $ResultFile) {
        try { $blocked = Get-Content -Path $ResultFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $blocked = $null }
        Remove-Item -Path $ResultFile -Force -ErrorAction SilentlyContinue
        if ($blocked -and $blocked.ok -eq $false) { break }
      }

      $nowPid = Get-ListenerPid
      if ($nowPid -and $nowPid -ne $beforePid) {
        $h = Test-Health
        if ($h) {
          Write-Host ("  ✅ 重啟完成：PID {0} → {1}（版本 {2}）" -f $beforePid, $nowPid, $h.version) -ForegroundColor Green
          Write-Host ("     http://127.0.0.1:{0}" -f $Port)
          $ok = $true
          break
        }
      }
    }

    if ($ok) { return }

    if ($blocked) {
      Write-Host ''
      Write-Host ("  ⛔ 重啟沒有完成：{0}" -f $blocked.message) -ForegroundColor Yellow
      if ($blocked.status) {
        foreach ($b in $blocked.status.busy) { Write-Host ("     • {0}：{1}" -f $b.label, $b.detail) -ForegroundColor Yellow }
      }
      return
    }

    Remove-Item -Path $FlagFile -Force -ErrorAction SilentlyContinue
    Write-Host '  沒有反應（伺服器可能不是由啟動器啟動）→ 改用管理員方式。' -ForegroundColor Yellow
  }
}

# ======================================================================
# 2) 管理員方式（停止工作 → 清 port → 再啟動）
# ======================================================================
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)

if (-not $isAdmin) {
  Write-Step '2) 需要提高權限（會跳 UAC，請按「是」）'
  $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $MyInvocation.MyCommand.Path,
    '-TaskName', $TaskName, '-Port', "$Port", '-ForceElevated')
  if ($Force) { $argList += '-Force' }
  if ($WaitJobs) { $argList += '-WaitJobs' }
  try {
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argList | Out-Null
  } catch {
    Write-Host ("提高權限失敗：{0}" -f $_.Exception.Message) -ForegroundColor Red
    Write-Host '請改用「以系統管理員身分執行」的 PowerShell 再跑一次。'
    exit 1
  }
  Write-Host '已交給提高權限的視窗處理（結果會顯示在那個視窗）。'
  exit 0
}

Write-Step 'A) 停止工作排程器工作'
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  Write-Host ("  已停止「{0}」（目前狀態：{1}）" -f $TaskName, (Get-ScheduledTask -TaskName $TaskName).State)
} else {
  Write-Host '  沒有找到工作排程器工作' -ForegroundColor DarkGray
}

Write-Step ("B) 清掉 port {0} 上殘留的行程" -f $Port)
$conn = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
foreach ($c in $conn) {
  Write-Host ("  結束 PID {0}" -f $c.OwningProcess)
  Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
}
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
  Where-Object { $_.CommandLine -match 'autostart\\start-server\.ps1' } |
  ForEach-Object { Write-Host ("  結束舊啟動器 PID {0}" -f $_.ProcessId); Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 3

Write-Step 'C) 啟動'
if ($task) {
  Start-ScheduledTask -TaskName $TaskName
  Write-Host ("  已啟動工作「{0}」" -f $TaskName)
} else {
  Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList @(
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $Launcher, '-Port', "$Port"
  ) | Out-Null
  Write-Host '  已直接啟動啟動器'
}

Write-Step 'D) 健康檢查'
$ok = $false
for ($i = 0; $i -lt 12; $i++) {
  Start-Sleep -Seconds 2
  $h = Test-Health
  if ($h) {
    Write-Host ("  ✅ OK：版本 {0} ｜ commit {1} ｜ http://127.0.0.1:{2}" -f $h.version, $h.lastCommitShort, $Port) -ForegroundColor Green
    $ok = $true
    break
  }
}
if (-not $ok) {
  Write-Host '  失敗：20 秒內沒有回應，請看 data\logs\autostart.log 與 server-*.err.log' -ForegroundColor Red
}

Write-Host ''
Start-Sleep -Seconds 3
