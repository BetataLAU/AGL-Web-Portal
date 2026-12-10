#Requires -Version 5.1
<#
.SYNOPSIS
  AGL-Web-Portal 常駐啟動器（給「工作排程器」在開機／登入時呼叫）。

.DESCRIPTION
  專門解決「Windows Update 自動重開機 → 網站就沒了」的問題：
    * 開機（或登入）後自動把 `node server.js` 拉起來
    * 只在指定 port 空著時才啟動；port 上已經是本站（/api/app-info 有回應）就直接結束，
      避免和手動開的開發伺服器搶 port
    * node 意外結束會自動重啟；若在 30 秒內連續結束 5 次（改壞程式、DB 壞掉…）就停止重啟並記錄，
      不會變成無限迴圈把 CPU 吃滿
    * 所有輸出寫到 data\logs\，方便事後追查

.NOTES
  手動執行（前景，看得到 log）：
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\autostart\start-server.ps1
  換 port／只給本機連：
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\autostart\start-server.ps1 -Port 3000 -BindHost 127.0.0.1
  只跑一次（node 結束就跟著結束，不自動重啟）：
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\autostart\start-server.ps1 -Once

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\autostart\start-server.ps1 -Port 3000
#>
[CmdletBinding()]
param(
  # 監聽的 port（同時設進 node 的 PORT 環境變數）
  [int]$Port = 3000,
  # 綁定位址：0.0.0.0＝區網也連得到（預設，與 npm start 相同）；127.0.0.1＝只有本機
  [string]$BindHost = '0.0.0.0',
  # node 結束後是否自動重啟（預設 true）；-Once 給「只想確認能不能起來」用
  [switch]$Once
)

$ErrorActionPreference = 'Continue'

# ===== 路徑 =====
# 這個檔案在 <repo>\scripts\autostart\ → repo 根目錄往上兩層
$Root    = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$LogDir  = Join-Path $Root 'data\logs'
$LogFile = Join-Path $LogDir 'autostart.log'

if (-not (Test-Path $LogDir)) {
  New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
}

function Write-Log {
  param([string]$Message, [string]$Level = 'INFO')
  $line = '{0} [{1}] {2}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $Level, $Message
  Write-Host $line
  try { Add-Content -Path $LogFile -Value $line -Encoding UTF8 } catch { }
}

# ===== node 執行檔 =====
$NodeExe = $null
foreach ($candidate in @(
    'C:\Program Files\nodejs\node.exe',
    'C:\Program Files (x86)\nodejs\node.exe'
  )) {
  if (Test-Path $candidate) { $NodeExe = $candidate; break }
}
if (-not $NodeExe) {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { $NodeExe = $cmd.Source }
}
if (-not $NodeExe) {
  Write-Log '找不到 node.exe（Node.js 未安裝或不在 PATH），無法啟動伺服器。' 'ERROR'
  exit 1
}
if (-not (Test-Path (Join-Path $Root 'server.js'))) {
  Write-Log "找不到 server.js（根目錄判定為 $Root），無法啟動伺服器。" 'ERROR'
  exit 1
}

# ===== port／健康檢查小工具 =====
function Test-PortBusy {
  param([int]$P)
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $iar = $client.BeginConnect('127.0.0.1', $P, $null, $null)
    if (-not $iar.AsyncWaitHandle.WaitOne(700)) { return $false }
    $client.EndConnect($iar)
    return $true
  } catch {
    return $false
  } finally {
    $client.Close()
  }
}

# 回傳 /api/app-info 的物件；不是本站（或沒有回應）就回 $null
function Get-PortalHealth {
  param([int]$P)
  try {
    return Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/api/app-info" -f $P) -TimeoutSec 6
  } catch {
    return $null
  }
}

# 把這一輪的 stdout / stderr 併進 server-YYYYMMDD.log（Start-Process 的 redirect 會覆蓋檔案，
# 所以每次重啟前先歸檔，才不會把上一次崩潰的訊息蓋掉）
function Save-LogsToArchive {
  param([string]$Stamp)
  $archive = Join-Path $LogDir ("server-{0}.log" -f (Get-Date).ToString('yyyyMMdd'))
  try {
    Add-Content -Path $archive -Value ("===== {0} =====" -f $Stamp) -Encoding UTF8
    foreach ($f in @($OutLog, $ErrLog)) {
      if ($f -and (Test-Path $f)) {
        $txt = Get-Content -Path $f -Raw -Encoding UTF8
        if ($txt -and $txt.Trim()) {
          Add-Content -Path $archive -Value $txt.TrimEnd() -Encoding UTF8
        }
      }
    }
  } catch {
    Write-Log ("歸檔 log 失敗：{0}" -f $_.Exception.Message) 'WARN'
  }
}

# ===== 環境變數（只影響這個啟動器拉起的 node）=====
$env:PORT = "$Port"
$env:HOST = $BindHost
# 讓 server.js 在 port 被占用時「不要」偷偷換 port（否則工作排程器會開在 3001，使用者找不到）
$env:PORT_STRICT = '1'
# 以 SYSTEM 身分執行時，git 會以「dubious ownership」拒絕讀取專案（/api/app-info 的 commit 會變空）。
# 用 git 的環境變數設定把這個 repo 標成 safe.directory —— 只影響這個啟動器拉起的 node，不必改系統設定。
$env:GIT_CONFIG_COUNT = '1'
$env:GIT_CONFIG_KEY_0 = 'safe.directory'
$env:GIT_CONFIG_VALUE_0 = ($Root -replace '\\', '/')

$Day    = (Get-Date).ToString('yyyyMMdd')
$OutLog = Join-Path $LogDir ("server-{0}.out.log" -f $Day)
$ErrLog = Join-Path $LogDir ("server-{0}.err.log" -f $Day)

Set-Location $Root

Write-Log ("啟動器開始：port={0} host={1} node={2} root={3} (powershell pid={4})" -f $Port, $BindHost, $NodeExe, $Root, $PID)

$rapidFailures = 0
while ($true) {
  # 1) port 已經有人用 → 判斷是不是本站
  if (Test-PortBusy -P $Port) {
    $health = Get-PortalHealth -P $Port
    if ($health) {
      Write-Log ("Port {0} 已有 AGL Web Portal 在執行（version={1}, commit={2}）→ 不需要再啟動，結束。" -f $Port, $health.version, $health.lastCommitShort)
      exit 0
    }
    Write-Log ("Port {0} 被其他程式占用，60 秒後重試（可關掉該程式或改用 -Port 指定別的 port）。" -f $Port) 'WARN'
    Start-Sleep -Seconds 60
    continue
  }

  # 2) 啟動 node
  $startedAt = Get-Date
  $proc = $null
  try {
    $proc = Start-Process -FilePath $NodeExe -ArgumentList @('server.js') `
      -WorkingDirectory $Root -NoNewWindow -PassThru `
      -RedirectStandardOutput $OutLog -RedirectStandardError $ErrLog
  } catch {
    Write-Log ("啟動 node 失敗：{0}" -f $_.Exception.Message) 'ERROR'
    exit 1
  }
  Write-Log ("node 已啟動 (pid={0})，輸出：{1}" -f $proc.Id, $OutLog)

  $proc.WaitForExit()
  $exitCode = '?'
  try {
    $proc.Refresh()
    if ($null -ne $proc.ExitCode) { $exitCode = $proc.ExitCode }
  } catch { $exitCode = '?' }
  $elapsed  = [int]((Get-Date) - $startedAt).TotalSeconds

  $stamp = '{0} exit={1} after={2}s' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $exitCode, $elapsed
  Save-LogsToArchive -Stamp $stamp
  Write-Log ("node 結束：{0}" -f $stamp)

  if ($Once) { exit $exitCode }

  # 3) 崩潰迴圈保護
  if ($elapsed -lt 30) { $rapidFailures++ } else { $rapidFailures = 0 }
  if ($rapidFailures -ge 5) {
    Write-Log ("連續 {0} 次在 30 秒內結束，停止自動重啟。請看 {1}" -f $rapidFailures, $ErrLog) 'ERROR'
    exit 1
  }

  Start-Sleep -Seconds 5
}
