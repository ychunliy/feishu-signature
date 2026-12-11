# 飞书多维表格电子签名

本仓库包含侧边栏插件、手机签字页面和后端服务。支持单人签字、单人手机号核对、多人会签和逐级签字，均不发送短信。

## 商品平台构建入口

如果发布平台从仓库根目录安装和构建，可使用以下设置：

| 项目 | 值 |
| --- | --- |
| 仓库分支 | `master` |
| 项目目录 | 仓库根目录（`.`） |
| 运行环境 | Node.js 18 或以上、npm 9 或以上 |
| 安装命令 | `npm ci`（也支持 `npm install`） |
| 构建命令 | `npm run build` |
| 产物目录 | `dist` |
| 页面入口 | `dist/index.html` |

根目录安装命令通过 `postinstall`，按原锁文件在 `esign-app/widget` 中安装插件依赖，包含构建所需开发依赖。安装时需要允许执行 npm 生命周期脚本；若平台禁用了安装脚本，请先额外运行 `npm run postinstall`。

根目录构建命令调用插件原有的生产构建，并把完整产物复制到根目录 `dist/`。产物包含页面、JavaScript、CSS 和原有插件元信息。不修改原 App ID、Block ID、后端地址和签字业务逻辑，也不调用 `opdev upload` 或自动发布商品。

上述入口用于兼容从根目录构建的环境。飞书商品平台的实际构建规则和失败原因仍需以平台日志为准。

## 目录与现有使用方式

| 路径 | 用途 |
| --- | --- |
| `esign-app/widget/` | 现有飞书侧边栏插件，原本的安装、开发、构建命令继续可用 |
| `esign-app/shared/` | 该插件使用的共享类型 |
| `feishu-bitable-esign/packages/server/` | 后端服务，继续独立部署到宝塔 |
| `feishu-bitable-esign/packages/h5/` | 手机签字页面，继续随后端独立部署 |
| `feishu-bitable-esign/packages/widget/` | 另一套托管式插件前端 |
| `marketplace-assets/` | 商品封面及详情介绍图 |
| `scripts/publish-plugin.cjs` | 根目录安装及构建转接脚本 |

原本在 `esign-app/widget/` 中执行 `npm run dev`、`npm run build` 的方式保持不变。根目录 `dist/` 只用于侧边栏插件，不包含后端、手机签字页、数据库或本地密钥。

生产插件继续使用 `esign-app/widget/.env.production` 中配置的后端地址；如平台设置了 `VITE_API_BASE_URL` 环境变量，则以该变量为准。请勿将其设置为本机 `localhost` 地址。

签字业务及宝塔部署说明见 [完整项目说明](feishu-bitable-esign/README.md)。
