#!/usr/bin/env bash
# Run with bash from the extracted update directory.
set -euo pipefail
TARGET=/www/wwwroot/feishu-signature/feishu-bitable-esign
SOURCE="$(cd "$(dirname "$0")/.." && pwd)"
cd "$SOURCE"
sha256sum -c SHA256SUMS.txt >/dev/null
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
pm2 jlist | node -e 'const fs=require("fs"),path=require("path"); const apps=JSON.parse(fs.readFileSync(0,"utf8")); const app=apps.find(a=>a.name==="esign"); if(!app || path.resolve(app.pm2_env.pm_cwd)!==path.resolve(process.argv[1],"packages/server")) { console.error("esign 的运行目录与更新目标不一致，请先核对 PM2 配置"); process.exit(1); }' "$TARGET"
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
# Keep existing public help/legal pages when this release does not replace them.
for part in h5 widget; do
  saved="$BACKUP/packages_${part}_dist"
  while IFS= read -r -d '' page; do
    relative="${page#"$saved/"}"
    [[ "$relative" == 'index.html' ]] && continue
    destination="$TARGET/packages/$part/dist/$relative"
    if [[ ! -e "$destination" ]]; then
      mkdir -p "$(dirname "$destination")"
      cp -a "$page" "$destination"
    fi
  done < <(find "$saved" -type f -name '*.html' -print0)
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
ready=0
for attempt in {1..15}; do
  if curl --fail --silent --max-time 2 http://127.0.0.1:3001/health | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{try{const h=JSON.parse(s);if(h.status!=="ok"||h.version!=="batch-sequential-v1")process.exitCode=1;}catch{process.exitCode=1;}})'; then
    ready=1
    break
  fi
  sleep 1
done
[[ "$ready" == 1 ]] || { echo '更新后的服务未通过启动检查'; false; }
pm2 save
trap - ERR
echo '服务已更新，开始验证公网版本、签字页面和插件页面。'
node deploy/check-live.cjs --public
echo "更新完成；备份目录：$BACKUP"
