/**
 * 服务器入口
 *
 * 启动流程:
 *   1. 加载 dotenv 环境变量
 *   2. 初始化 SQLite 数据库
 *   3. 配置 Express 中间件 (cors, json, 静态文件)
 *   4. 挂载 API 路由
 *   5. 静态托管 H5 页面
 *   6. 监听端口
 */
import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';

// 初始化数据库 (导入即执行建表)
import './db';

import sessionsRouter from './routes/sessions';
import signRouter from './routes/sign';
import feishuLoginRouter from './routes/feishu-login';
import { protectSignature } from './services/signature-url';
import { PUBLIC_URL } from './services/public-url';

const app = express();
// Only the local Nginx proxy may supply forwarded client IPs.
app.set('trust proxy', 'loopback');
const PORT = parseInt(process.env.PORT || '3001', 10);

// ==================== 中间件 ====================

// 跨域支持
// 注意: 若 Nginx 已注入 CORS 头, 这里不能再重复设置,
// 否则响应会包含两个 Access-Control-Allow-Origin, 浏览器会直接判定跨域失败
app.use((req, res, next) => {
  if (!res.getHeader('Access-Control-Allow-Origin')) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Content-Disposition');
  }
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});

// JSON 解析 (提高 limit 以支持 base64 签名图片)
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// ==================== 静态文件 ====================

// 使用 process.cwd() 作为基础目录 (npm 脚本始终从 packages/server 运行)
const SERVER_ROOT = process.cwd();

// 确保上传目录存在
const uploadsDir = path.resolve(SERVER_ROOT, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// 托管上传的签名图片
app.use('/uploads', protectSignature, express.static(uploadsDir));

// 托管 H5 前端 (生产模式, 从 h5/dist 读取)
const h5DistPath = path.resolve(SERVER_ROOT, '../h5/dist');
if (fs.existsSync(h5DistPath)) {
  app.use('/h5', express.static(h5DistPath));
  console.log(`[H5] 静态文件目录: ${h5DistPath}`);
} else {
  console.warn(
    `[H5] dist 目录不存在: ${h5DistPath}\n` +
    '     开发模式请单独运行 H5 (cd packages/h5 && npm run dev)'
  );
}

// 托管 Widget 前端 (生产模式, 从 widget/dist 读取)
const widgetDistPath = path.resolve(SERVER_ROOT, '../widget/dist');
if (fs.existsSync(widgetDistPath)) {
  app.use('/widget', express.static(widgetDistPath));
  console.log(`[Widget] 静态文件目录: ${widgetDistPath}`);
} else {
  console.warn(
    `[Widget] dist 目录不存在: ${widgetDistPath}\n` +
    '     开发模式请单独运行 Widget (cd packages/widget && npm run dev)'
  );
}

// ==================== API 路由 ====================

app.use('/api/sessions', sessionsRouter);
app.use('/api/sign', signRouter);
app.use('/api/auth/feishu', feishuLoginRouter);

// ==================== 健康检查 ====================

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    version: '2026-12-14-sms-verification',
    publicUrl: PUBLIC_URL,
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

// ==================== 404 处理 ====================

app.use((_req, res) => {
  res.status(404).json({
    code: 404,
    message: '接口不存在',
    data: null,
  });
});

// ==================== 全局错误处理 ====================

app.use(
  (
    err: Error,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction
  ) => {
    console.error('[全局错误]', err);
    res.status(500).json({
      code: 500,
      message: err.message || '服务器内部错误',
      data: null,
    });
  }
);

// ==================== 启动服务器 ====================

app.listen(PORT, () => {
  console.log('');
  console.log('========================================');
  console.log('  飞书 Bitable 电子签名服务已启动');
  console.log(`  端口: ${PORT}`);
  console.log(`  API:   http://localhost:${PORT}/api`);
  console.log(`  H5:    http://localhost:${PORT}/h5`);
  console.log(`  Widget: http://localhost:${PORT}/widget`);
  console.log(`  上传:  http://localhost:${PORT}/uploads`);
  console.log('========================================');
  console.log('');
});

export default app;
