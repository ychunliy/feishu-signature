const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const widget = path.join(root, 'esign-app', 'widget');
const source = path.join(widget, 'dist');
const output = path.join(root, 'dist');

function runNpm(args) {
  // npm supplies its CLI path on Windows and Linux. Avoid shell-specific commands.
  const cli = process.env.npm_execpath;
  if (!cli || !fs.existsSync(cli)) {
    throw new Error('请在仓库根目录通过 npm install / npm ci / npm run build 调用此脚本。');
  }
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`插件命令失败（退出码 ${result.status ?? result.signal}），停止发布构建。`);
  }
}

function validateBuild(directory) {
  for (const file of ['index.html', 'index.json', 'project.config.json']) {
    if (!fs.statSync(path.join(directory, file)).isFile()) {
      throw new Error(`缺少插件构建文件：${file}`);
    }
  }
  const project = JSON.parse(fs.readFileSync(path.join(directory, 'project.config.json'), 'utf8'));
  const block = JSON.parse(fs.readFileSync(path.join(directory, 'index.json'), 'utf8'));
  const app = JSON.parse(fs.readFileSync(path.join(root, 'esign-app', 'app.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(widget, 'block.json'), 'utf8'));
  if (project.appid !== app.appId || block.blockTypeID !== manifest.blockTypeID) {
    throw new Error('构建产物与原应用/插件标识不一致，停止发布构建。');
  }
  const html = fs.readFileSync(path.join(directory, 'index.html'), 'utf8');
  const assets = [...html.matchAll(/(?:src|href)=["']([^"']+\.(?:js|css)(?:\?[^"']*)?)["']/g)];
  if (!assets.length) throw new Error('插件入口没有引用 JavaScript 或 CSS 资源。');
  for (const [, url] of assets) {
    const file = path.resolve(directory, url.split('?')[0]);
    if (!file.startsWith(directory + path.sep) || !fs.existsSync(file)) {
      throw new Error(`插件入口引用了无效的资源路径：${url}`);
    }
  }
}

try {
  if (process.argv[2] === 'install') {
    // Keep the existing widget lockfile and dependency location. Dev dependencies
    // contain the bundler and must be installed even when NODE_ENV=production.
    runNpm(['ci', '--prefix', widget, '--include=dev', '--no-audit', '--no-fund']);
  } else if (process.argv[2] === 'build') {
    runNpm(['run', 'build', '--prefix', widget]);
    validateBuild(source);
    // Only replace this root-level generated directory after a successful build.
    // The widget's own dist and the server/H5 projects keep their original paths.
    fs.rmSync(output, { recursive: true, force: true });
    fs.cpSync(source, output, { recursive: true });
    validateBuild(output);
    console.log('发布构建完成：dist/index.html（原 App ID、Block ID 保持一致）');
  } else {
    throw new Error('未知操作，请使用 npm install / npm ci / npm run build。');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
