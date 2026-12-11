const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const project = path.join(root, 'feishu-bitable-esign');
const widget = path.join(project, 'packages', 'widget');
const source = path.join(widget, 'dist');
const output = path.join(root, 'dist');

function runNpm(args, env = {}) {
  // npm supplies its CLI path on Windows and Linux. Avoid shell-specific commands.
  const cli = process.env.npm_execpath;
  if (!cli || !fs.existsSync(cli)) {
    throw new Error('请在仓库根目录通过 npm install / npm ci / npm run build 调用此脚本。');
  }
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`插件命令失败（退出码 ${result.status ?? result.signal}），停止发布构建。`);
  }
}

function validateBuild(directory) {
  if (!fs.statSync(path.join(directory, 'index.html')).isFile()) {
    throw new Error('缺少侧边栏插件入口：index.html');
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
    // Install the sidebar workspace using its existing lockfile. Build tools
    // are needed even when the publishing platform sets NODE_ENV=production.
    runNpm(['ci', '--prefix', project, '--workspace=packages/widget', '--include=dev', '--no-audit', '--no-fund']);
  } else if (process.argv[2] === 'build') {
    // Local preview overrides must not leak localhost into committed assets.
    const productionEnv = fs.readFileSync(path.join(widget, '.env.production'), 'utf8');
    const configuredUrl = productionEnv.match(/^VITE_API_BASE_URL=(.+)$/m)?.[1].trim();
    const apiUrl = process.env.VITE_API_BASE_URL || configuredUrl;
    const parsedUrl = new URL(apiUrl);
    if (parsedUrl.protocol !== 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(parsedUrl.hostname)) {
      throw new Error('商品构建需要公网 HTTPS 后端地址。');
    }
    runNpm(['run', 'build', '--prefix', project, '--workspace=packages/widget'], { VITE_API_BASE_URL: apiUrl });
    validateBuild(source);
    // Only replace this root-level generated directory after a successful build.
    // The sidebar workspace retains its own dist for the existing server deploy.
    fs.rmSync(output, { recursive: true, force: true });
    fs.cpSync(source, output, { recursive: true });
    validateBuild(output);
    console.log('侧边栏商品构建完成：dist/index.html');
  } else {
    throw new Error('未知操作，请使用 npm install / npm ci / npm run build。');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
