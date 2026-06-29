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
import adminRoutes from './routes/admin.js';
import { getDb } from './db/index.js';
import { decrypt } from './routes/admin.js';

// 健康检查
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// 业务路由
app.use('/api/auth', authRoutes);
app.use('/api/teacher', teacherRoutes);
app.use('/api/student', studentRoutes);
app.use('/api/admin', adminRoutes);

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

// 启动时自动初始化数据库 + 解密 API 密钥 + 自检
import { initDatabase } from './db/init.js';
import { existsSync } from 'node:fs';

app.listen(PORT, () => {
  const dbPath = process.env.DB_PATH || path.resolve(__dirname, 'zhixue.db');
  const initResult = initDatabase(dbPath);

  if (initResult.created) {
    console.log(`[zhixue] ✅ 数据库自动初始化完成`);
    console.log(`[zhixue] 🔑 管理员账号: admin / admin123`);
    console.log(`[zhixue] ⚠️  首次登录后请及时修改默认密码`);
  }

  // 解密 API 密钥
  try {
    const db = getDb();
    const row = db.prepare("SELECT encrypted_value, iv, auth_tag FROM system_settings WHERE key = 'deepseek_api_key'").get();
    if (row) {
      process.appApiKey = decrypt(row.encrypted_value, row.iv, row.auth_tag);
      console.log(`[zhixue] 🔐 API 密钥已加载（加密存储）`);
    }
  } catch { /* 无密钥或解密失败 */ }

  // ---- 系统自检 ----
  const checks = [];
  try {
    const db = getDb();
    // 表完整性
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
    const required = ['users','classes','knowledge_maps','knowledge_nodes','question_bank_items','answer_records','student_node_stats','tasks','system_settings'];
    const missing = required.filter(t => !tables.includes(t));
    checks.push({ name: '数据库表', ok: missing.length === 0, detail: missing.length ? '缺表:' + missing.join(',') : tables.length + ' 张表' });

    // 管理员账号
    const admin = db.prepare("SELECT id FROM users WHERE username='admin' AND role='admin'").get();
    checks.push({ name: '管理员账号', ok: !!admin, detail: admin ? 'admin' : '未创建' });

    // 教师账号数
    const teacherCount = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role='teacher'").get().c;
    checks.push({ name: '教师账号', ok: true, detail: teacherCount + ' 个' });

    // API 密钥
    const keyRow = db.prepare("SELECT 1 AS x FROM system_settings WHERE key='deepseek_api_key'").get();
    checks.push({ name: 'DeepSeek API', ok: !!keyRow, detail: keyRow ? '已配置' : '未配置（AI功能受限）' });

    // 静态文件
    const staticFiles = ['login.html','shared/theme.css','student/starmap.html','teacher/dashboard.html','admin/dashboard.html'];
    const missingFiles = staticFiles.filter(f => !existsSync(path.resolve(__dirname, 'public', f)));
    checks.push({ name: '静态文件', ok: missingFiles.length === 0, detail: missingFiles.length ? '缺:' + missingFiles.join(',') : staticFiles.length + ' 个' });
  } catch (err) {
    checks.push({ name: '自检异常', ok: false, detail: err.message });
  }

  console.log(`\n[zhixue] ════════════ 系统自检 ════════════`);
  for (const c of checks) {
    console.log(`[zhixue]   ${c.ok ? '✅' : '❌'} ${c.name}: ${c.detail}`);
  }
  console.log(`[zhixue] ═══════════════════════════════\n`);

  console.log(`[zhixue] 智学系统启动成功`);
  console.log(`[zhixue] 端口: ${PORT}`);
  console.log(`[zhixue] 🔗 请登录: http://localhost:${PORT}/login.html`);
  console.log(`[zhixue] 环境: ${process.env.NODE_ENV || 'development'}`);
});

export default app;
