param(
  [ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9_-]+$')]
  [string]$ReleaseName = 'esign-update-remember-v5'
)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path $PSScriptRoot -Parent
$sourceRoot = Join-Path $taskRoot 'feishu-bitable-esign'
$stageRoot = Join-Path $taskRoot "_deploy/$ReleaseName"
$archivePath = "$stageRoot.zip"
if ((Test-Path -LiteralPath $stageRoot) -or (Test-Path -LiteralPath $archivePath)) { throw 'Package already exists. Choose a new release name.' }
New-Item -ItemType Directory -Path $stageRoot | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding($false)

foreach ($part in @('server', 'h5', 'widget')) {
  $destination = Join-Path $stageRoot "packages/$part"
  New-Item -ItemType Directory -Path $destination -Force | Out-Null
  foreach ($item in @('src', 'dist', 'package.json', 'tsconfig.json', 'vite.config.ts')) {
    $sourcePath = Join-Path $sourceRoot "packages/$part/$item"
    if (Test-Path -LiteralPath $sourcePath) { Copy-Item -LiteralPath $sourcePath -Destination $destination -Recurse }
  }
}
Copy-Item -LiteralPath (Join-Path $sourceRoot 'packages/server/tests') -Destination (Join-Path $stageRoot 'packages/server') -Recurse
Copy-Item -LiteralPath (Join-Path $sourceRoot 'packages/h5/tests') -Destination (Join-Path $stageRoot 'packages/h5') -Recurse
foreach ($item in @('shared', 'docs', 'package.json', 'package-lock.json')) {
  Copy-Item -LiteralPath (Join-Path $sourceRoot $item) -Destination $stageRoot -Recurse
}
# Some server unzip tools misdecode Chinese names. Keep package paths ASCII.
Get-ChildItem -LiteralPath (Join-Path $stageRoot 'docs') -File | Where-Object { $_.Name -match '[^\x00-\x7F]' } | ForEach-Object {
  if ($_.Name -ne '扫码本人识别与逐级签字.md') { throw "Unknown non-ASCII document: $($_.Name)" }
  Rename-Item -LiteralPath $_.FullName -NewName 'identity-and-sequential-signing.md'
}
$deployDir = Join-Path $stageRoot 'deploy'
New-Item -ItemType Directory -Path $deployDir | Out-Null
foreach ($item in @('apply-update.sh','check-live.cjs','set-public-url.cjs','ecosystem.config.js','UPDATE-BATCH.md')) {
  Copy-Item -LiteralPath (Join-Path $sourceRoot "deploy/$item") -Destination $deployDir
}
Get-ChildItem -LiteralPath $deployDir -Filter '*.sh' -File | ForEach-Object {
  [System.IO.File]::WriteAllText($_.FullName, [System.IO.File]::ReadAllText($_.FullName).Replace("`r`n", "`n"), $utf8)
}

# Package only builds whose application code includes the new batch workflow
# and points to the production backend. No environment files are included.
$widgetBuilds = @(
  @((Join-Path $sourceRoot 'packages/widget/dist'), 'sidebar-widget-upload.zip'),
  @((Join-Path $taskRoot 'esign-app/widget/dist'), 'lark-widget-upload.zip')
)
Add-Type -AssemblyName System.IO.Compression.FileSystem
foreach ($build in $widgetBuilds) {
  if (-not (Test-Path -LiteralPath (Join-Path $build[0] 'index.html'))) { throw 'Missing widget build.' }
  $jsFiles = @(Get-ChildItem -LiteralPath $build[0] -Filter '*.js' -Recurse -File)
  $jsText = ($jsFiles | ForEach-Object { [System.IO.File]::ReadAllText($_.FullName) }) -join "`n"
  if (-not $jsText.Contains('batchConfirm') -or -not $jsText.Contains('https://www.geeksdom.com.cn/esign')) { throw "Stale or non-production widget: $($build[1])" }
  if ($jsText -match 'http://(localhost|127\.0\.0\.1):(3011|5173|5174|5175|5176)') { throw 'Local development URL found in widget.' }
  [System.IO.Compression.ZipFile]::CreateFromDirectory($build[0], (Join-Path $stageRoot $build[1]))
}
$serverEntry = Join-Path $stageRoot 'packages/server/dist/packages/server/src/index.js'
if (-not ([System.IO.File]::ReadAllText($serverEntry)).Contains('batch-sequential-v1')) { throw 'Stale backend build.' }
$h5Text = ((Get-ChildItem -LiteralPath (Join-Path $stageRoot 'packages/h5/dist') -Filter '*.js' -Recurse -File | ForEach-Object { [System.IO.File]::ReadAllText($_.FullName) }) -join "`n")
if (-not $h5Text.Contains('https://www.geeksdom.com.cn/esign') -or -not $h5Text.Contains('batch-table') -or -not $h5Text.Contains('/api/sessions/')) { throw 'Stale or non-production H5 build.' }
if ($h5Text -match 'http://(localhost|127\.0\.0\.1):\d+') { throw 'Local development URL found in H5.' }
$attachmentRoute = Join-Path $stageRoot 'packages/server/dist/packages/server/src/routes/sessions.js'
if (-not ([System.IO.File]::ReadAllText($attachmentRoute)).Contains('/:sessionId/attachments/:recordId/:fieldId/:fileToken')) { throw 'Missing attachment route in backend build.' }
$rememberedService = Join-Path $stageRoot 'packages/server/dist/packages/server/src/services/remembered-identity.js'
if (-not (Test-Path -LiteralPath $rememberedService) -or -not $h5Text.Contains('/resume-identity') -or -not $h5Text.Contains('/forget-identity')) { throw 'Missing remembered identity build.' }
if (-not $h5Text.Contains('location.replace')) { throw 'Missing canonical signing URL redirect.' }
$taskCommit = (& git -C $taskRoot rev-parse HEAD).Trim()
[System.IO.File]::WriteAllText((Join-Path $stageRoot 'RELEASE.txt'), "Release: $ReleaseName`nAPI compatibility version: batch-sequential-v1`nBase commit: $taskCommit`nIncludes 30-day same-browser same-table remembered identity, completed-content viewing, identity switching, sequential predecessor signatures, batch tables, and authenticated attachments. Multi-signing keeps original record scope.`nBackend integration tests: 59 passed (mock SMS and Feishu). Production URLs used for all frontend builds.`nNo environment files, credentials, databases, uploads, or dependencies included.`nFollow deploy/UPDATE-BATCH.md. Run bash deploy/apply-update.sh in the extracted update directory.`n", $utf8)

$manifest = Get-ChildItem -LiteralPath $stageRoot -Recurse -File | Sort-Object FullName | ForEach-Object {
  $relative = $_.FullName.Substring($stageRoot.Length + 1).Replace('\', '/')
  if ($relative -match '[^\x00-\x7F]') { throw "Non-ASCII package path: $relative" }
  if ($relative -match '(^|/)(node_modules|uploads|\.env(?:\..*)?|data\.db(?:-.*)?)(/|$)') { throw "Private file in package: $relative" }
  '{0}  {1}' -f (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant(), $relative
}
[System.IO.File]::WriteAllText((Join-Path $stageRoot 'SHA256SUMS.txt'), (($manifest -join "`n") + "`n"), $utf8)
[System.IO.Compression.ZipFile]::CreateFromDirectory($stageRoot, $archivePath)
$archive = [System.IO.Compression.ZipFile]::OpenRead($archivePath)
try {
  $entries = @($archive.Entries | ForEach-Object { $_.FullName.Replace('\', '/') })
  foreach ($required in @('deploy/apply-update.sh','deploy/UPDATE-BATCH.md','packages/server/dist/packages/server/src/index.js','packages/h5/dist/index.html','packages/widget/dist/index.html','lark-widget-upload.zip','sidebar-widget-upload.zip','SHA256SUMS.txt')) {
    if ($entries -notcontains $required) { throw "Missing package entry: $required" }
  }
  Write-Output "Verified $($entries.Count) archive entries."
} finally { $archive.Dispose() }
Get-Item -LiteralPath $archivePath | Select-Object FullName,Length
Get-FileHash -LiteralPath $archivePath -Algorithm SHA256 | Select-Object Hash
