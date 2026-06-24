/**
 * Zhixue 智学系统 — Express 入口
 */
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 加载环境变量
dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 8888;

// ==================== 中间件 ====================

// 请求超时 — 非 SSE 端点 10 秒超时
app.use((req, res, next) => {
  if (req.path.includes('/dashboard/stream')) return next();
  res.setTimeout(10000, () => {
    if (!res.headersSent) {
      res.status(503).json({ error: '请求超时，请重试' });
    }
    req.destroy?.();
  });
  next();
});

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// 文件上传 — express-fileupload
import fileUpload from 'express-fileupload';
app.use(fileUpload({ limits: { fileSize: 10 * 1024 * 1024 } }));

// ==================== 静态文件 ====================
// 前端页面
app.use(express.static(path.resolve(__dirname, 'public')));

// ==================== 路由 ====================

import authRoutes from './routes/auth.js';
import teacherRoutes from './routes/teacher.js';
import studentRoutes from './routes/student.js';
import { getDb } from './db/index.js';

// 健康检查
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// 业务路由
app.use('/api/auth', authRoutes);
app.use('/api/teacher', teacherRoutes);
app.use('/api/student', studentRoutes);

// ==================== 错误处理 ====================

app.use((err, req, res, next) => {
  console.error('[error]', err.stack || err.message);
  // 数据库错误的友好提示
  const msg = err.message || '';
  if (msg.includes('no such table')) {
    return res.status(500).json({ error: '数据库未初始化，请运行 node db/init.js 初始化数据库' });
  }
  if (msg.includes('SQLITE_ERROR') || msg.includes('sqlite')) {
    return res.status(500).json({ error: '数据库异常，请联系管理员' });
  }
  res.status(err.status || 500).json({
    error: process.env.NODE_ENV === 'production'
      ? '服务器内部错误'
      : err.message,
  });
});

// ==================== 启动 ====================

app.listen(PORT, () => {
  console.log(`[zhixue] 智学系统启动成功`);
  console.log(`[zhixue] 端口: ${PORT}`);
  console.log(`[zhixue] 健康检查: http://localhost:${PORT}/api/health`);
  console.log(`[zhixue] 环境: ${process.env.NODE_ENV || 'development'}`);
});

export default app;
