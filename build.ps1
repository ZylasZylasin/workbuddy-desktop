# WorkBuddy Desktop 构建脚本（Windows）
# 用法：
#   .\build.ps1              出安装包 + 便携版
#   .\build.ps1 -Portable    只出便携版
#   .\build.ps1 -Run         构建前先用 npm start 跑一次
param(
  [switch]$Portable,
  [switch]$Run,
  [switch]$Clean
)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

function Info($m) { Write-Host "[build] $m" -ForegroundColor Cyan }
function Warn($m) { Write-Host "[warn ] $m" -ForegroundColor Yellow }

Info "检查 Node.js"
try {
  $node = (node -v).Trim()
  $npm = (npm -v).Trim()
  Info "node $node / npm $npm"
} catch {
  throw "未找到 Node.js，请先安装 18 或更高版本：https://nodejs.org/"
}

if (-not (Test-Path 'runtime\wb2api.exe')) {
  Warn "runtime\wb2api.exe 不存在。"
  Warn "请到 https://github.com/linguo2625469/workbuddy2api-panel/releases"
  Warn "下载 wb2api-panel-vX.Y.Z-windows-amd64.zip，解压后把 wb2api.exe 放到 runtime\ 目录。"
  Warn "（不阻断构建，但装出来的程序会提示缺少网关）"
}

if ($Clean) {
  Info "清理 node_modules 与 dist"
  Remove-Item -Recurse -Force node_modules, dist -ErrorAction SilentlyContinue
}

if (-not (Test-Path 'node_modules')) {
  Info "安装依赖（首次约 2-5 分钟，Electron 体积较大）"
  if (-not $env:ELECTRON_MIRROR) {
    Warn "如需国内加速：`$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'"
  }
  npm install
  if ($LASTEXITCODE -ne 0) { throw "npm install 失败" }
}

Info "运行单元测试"
npm test
if ($LASTEXITCODE -ne 0) { throw "测试未通过，先修测试再打包" }

if ($Run) {
  Info "开发态启动"
  npm start
  exit 0
}

if ($Portable) {
  Info "打包便携版"
  npm run dist:portable
} else {
  Info "打包 NSIS 安装包 + 便携版"
  npm run dist
}
if ($LASTEXITCODE -ne 0) { throw "打包失败" }

Info "完成，产物在 dist\ 目录："
Get-ChildItem dist -Filter *.exe | ForEach-Object { "  $($_.Name)  $([math]::Round($_.Length/1MB,1)) MB" }
