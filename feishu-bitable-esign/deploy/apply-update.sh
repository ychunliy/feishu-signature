#!/usr/bin/env bash
# Run with bash from the extracted update directory.
set -euo pipefail
TARGET=/www/wwwroot/feishu-signature/feishu-bitable-esign
SOURCE="$(cd "$(dirname "$0")/.." && pwd)"
[[ "$(realpath "$TARGET")" == "$TARGET" ]] || { echo '项目目录不符合预期'; exit 1; }
[[ -f "$TARGET/packages/server/.env" ]] || { echo '未找到服务器 .env，请先在服务器上配置凭证'; exit 1; }
[[ "$SOURCE" != "$TARGET" ]] || { echo '请将更新包解压至独立目录，避免覆盖尚未备份的文件'; exit 1; }
for part in packages/server/dist packages/h5/dist packages/widget/dist; do
  [[ -d "$SOURCE/$part" ]] || { echo "缺少更新文件：$part"; exit 1; }
done
command -v node >/dev/null
command -v pm2 >/dev/null
# This release introduces no new backend runtime dependency.
node -e 'const r=require("module").createRequire(process.argv[1]+"/package.json"); for(const n of ["dotenv","express","better-sqlite3","uuid","qrcode"]) r(n)' "$TARGET/packages/server"
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="/www/backup/esign-$STAMP"
mkdir -p "$BACKUP"
chmod 700 "$BACKUP"
echo "备份目录：$BACKUP"
pm2 describe esign >/dev/null
pm2 stop esign
restart_on_error() {
  echo "更新未完成，正在恢复备份。备份位于 $BACKUP"
  trap - ERR
  for part in packages/server/dist packages/h5/dist packages/widget/dist; do
    saved="$BACKUP/$(echo "$part" | tr / _)"
    if [[ -d "$saved" ]]; then
      if [[ -d "$TARGET/$part" ]]; then mv "$TARGET/$part" "$BACKUP/failed-$(echo "$part" | tr / _)"; fi
      cp -a "$saved" "$TARGET/$part"
    fi
  done
  if [[ -f "$BACKUP/server.env" ]]; then cp -a "$BACKUP/server.env" "$TARGET/packages/server/.env"; fi
  pm2 restart esign --update-env || true
  exit 1
}
trap restart_on_error ERR
# Stopped SQLite can be copied consistently; include WAL files and uploads.
tar --exclude=node_modules --exclude=logs -czf "$BACKUP/before-update.tar.gz" -C "$TARGET" packages/server packages/h5/dist packages/widget/dist deploy
cp -a "$TARGET/packages/server/.env" "$BACKUP/server.env"
for part in packages/server/dist packages/h5/dist packages/widget/dist; do
  mv "$TARGET/$part" "$BACKUP/$(echo "$part" | tr / _)"
  cp -a "$SOURCE/$part" "$TARGET/$part"
done
cp -a "$SOURCE/packages/server/src/." "$TARGET/packages/server/src/"
cp -a "$SOURCE/packages/h5/src/." "$TARGET/packages/h5/src/"
cp -a "$SOURCE/packages/widget/src/." "$TARGET/packages/widget/src/"
cp -a "$SOURCE/shared/." "$TARGET/shared/"
cp -a "$SOURCE/deploy/." "$TARGET/deploy/"
cp -a "$SOURCE/package-lock.json" "$TARGET/package-lock.json"
cp -a "$SOURCE/packages/widget/package.json" "$TARGET/packages/widget/package.json"
node "$TARGET/deploy/set-public-url.cjs" "$TARGET/packages/server/.env"
cd "$TARGET"
node deploy/check-live.cjs --local
pm2 startOrRestart deploy/ecosystem.config.js --update-env
pm2 save
trap - ERR
echo '服务已更新，开始验证公网和飞书读取权限。'
node deploy/check-live.cjs --public
echo "更新完成；备份目录：$BACKUP"
