# 飞书多维表格电子签名

本仓库包含侧边栏插件、手机签字页面和后端服务。支持单人签字、手机号及短信验证、多人会签和整批数据逐级签字。普通单人签字无需短信，其余模式按服务器配置启用验证。

## 本地运行

在仓库根目录运行 `npm run dev`，同时启动后台、侧边栏和手机签字页面，无需切换目录。
首次开发若缺少依赖，先运行 `npm run setup:dev`；根目录 `npm ci` 只安装商品发布所需的侧边栏依赖。

| 部分 | 默认地址 | 单独启动 |
| --- | --- | --- |
| 侧边栏页面 | `http://localhost:5173` | `npm run dev:widget` |
| 手机签字页面 | `http://localhost:5174` | `npm run dev:h5` |
| 后台 | `http://localhost:3001` | `npm run dev:server` |

本地前端的 `VITE_API_BASE_URL` 应与后台端口一致，默认是 `http://localhost:3001`。
浏览器直接打开侧边栏页面用于预览，读取真实表格需在飞书插件环境中运行。
终端按 `Ctrl+C` 停止服务。Vite 自动生成的配置临时文件已忽略，无需提交。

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

根目录 `package.json` 声明 `output: "dist"`。安装命令通过 `postinstall`，使用 `feishu-bitable-esign/package-lock.json` 仅安装 `packages/widget` 工作区及构建所需开发依赖。安装时需要允许执行 npm 生命周期脚本；若平台禁用了安装脚本，请先额外运行 `npm run postinstall`。

根目录构建命令调用 `feishu-bitable-esign/packages/widget` 的生产构建，并把完整产物复制到根目录 `dist/`。这个侧边栏工程使用 `@lark-base-open/js-sdk`，与自定义插件已验证的连接方式一致。根目录 `dist/` 随代码提交，供商品平台检查和托管。

`esign-app/widget` 是另一个使用 `@lark-opdev/block-bitable-api` 的记录视图工程，包含 App ID 和 Block ID。它继续独立构建、上传；根目录的侧边栏商品构建不调用 `opdev upload`。

这两个插件的发布入口互相独立：更新「多维表格记录视图」的小组件版本不会更新表格右侧的侧边栏商品。侧边栏需从原商品后台发布包含最新源码及根目录 `dist/` 的版本。新版选择「逐级签字」后应显示「整批数据确认」；若没有此选项，当前加载的仍是旧页面。整批模式下，姓名和手机号不强制每行填写：缺少任一项的行保留为业务内容，填写完整姓名及有效手机号的行加入签字名单，至少需要一位签字人。两项都填写时仍会检查手机号格式。

上述入口用于兼容从根目录构建的环境。飞书商品平台的实际构建规则和失败原因仍需以平台日志为准。

## 目录与现有使用方式

| 路径 | 用途 |
| --- | --- |
| `esign-app/widget/` | 飞书记录视图插件，原本的安装、开发、构建命令继续可用 |
| `esign-app/shared/` | 记录视图插件使用的共享类型 |
| `feishu-bitable-esign/packages/server/` | 后端服务，继续独立部署到宝塔 |
| `feishu-bitable-esign/packages/h5/` | 手机签字页面，继续随后端独立部署 |
| `feishu-bitable-esign/packages/widget/` | 侧边栏商品及公网自定义插件前端 |
| `marketplace-assets/` | 商品封面及详情介绍图 |
| `scripts/publish-plugin.cjs` | 根目录安装及构建转接脚本 |

根目录 `dist/` 只用于侧边栏插件，不包含后端、手机签字页、数据库或本地密钥。

侧边栏生产插件使用 `feishu-bitable-esign/packages/widget/.env.production` 中配置的后端地址 `https://www.geeksdom.com.cn/esign`；如平台设置了 `VITE_API_BASE_URL` 环境变量，则以该变量为准。请勿将其设置为本机 `localhost` 地址。

## 发布范围与失败排查

商品发布范围由商品后台控制。选中“当前企业可见”时，应先在本企业内完成发布及验证；“公开”不可选时，需要向飞书确认该开发者账号的公开发布资格。

如果后台仅提示“由于异常原因，商品发布失败”，这个提示不足以确定是构建、部署还是审核环节失败。请保留商品 ID、提交时间和本次仓库提交号，向平台索取具体日志，避免重复提交同一份代码。

签字业务及宝塔部署说明见 [完整项目说明](feishu-bitable-esign/README.md)。
