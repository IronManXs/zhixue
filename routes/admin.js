/**
 * 管理员路由 — 教师管理 + API 密钥配置
 */
import { Router } from 'express';
import crypto from 'node:crypto';
import { getDb, transaction } from '../db/index.js';
import { authenticate, requireRole } from '../middlewares/auth.js';

const router = Router();

// 所有管理员路由需要认证 + admin 角色
router.use(authenticate);
router.use(requireRole('admin'));

/**
 * 从 JWT_SECRET 派生 AES 密钥
 */
function deriveKey() {
  const secret = process.env.JWT_SECRET || 'zhixue-dev-secret-key';
  return crypto.createHash('sha256').update(secret).digest();
}

/**
 * AES-256-GCM 加密
 */
function encrypt(plaintext) {
  const key = deriveKey();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  let encrypted = cipher.update(plaintext, 'utf-8', 'hex');
  encrypted += cipher.final('hex');
  return {
    encryptedValue: encrypted,
    iv: iv.toString('hex'),
    authTag: cipher.getAuthTag().toString('hex'),
  };
}

/**
 * AES-256-GCM 解密
 */
export function decrypt(encryptedValue, ivHex, authTagHex) {
  const key = deriveKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm', key, Buffer.from(ivHex, 'hex')
  );
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
  let plain = decipher.update(encryptedValue, 'hex', 'utf-8');
  plain += decipher.final('utf-8');
  return plain;
}

/**
 * GET /api/admin/settings/api-key/status
 * 查询 API 密钥是否已配置（不返回值本身）
 */
router.get('/settings/api-key/status', (req, res) => {
  const db = getDb();
  const row = db.prepare(
    "SELECT 1 AS configured FROM system_settings WHERE key = 'deepseek_api_key'"
  ).get();
  res.json({ configured: !!row });
});

/**
 * POST /api/admin/settings/api-key
 * 保存加密的 API 密钥
 */
router.post('/settings/api-key', (req, res) => {
  const { apiKey } = req.body;
  if (!apiKey || typeof apiKey !== 'string') {
    return res.status(400).json({ error: '请输入 API 密钥' });
  }

  const { encryptedValue, iv, authTag } = encrypt(apiKey.trim());

  const db = getDb();
  db.prepare(`
    INSERT INTO system_settings (key, encrypted_value, iv, auth_tag, updated_at)
    VALUES ('deepseek_api_key', ?, ?, ?, datetime('now', 'localtime'))
    ON CONFLICT(key) DO UPDATE SET
      encrypted_value = excluded.encrypted_value,
      iv = excluded.iv,
      auth_tag = excluded.auth_tag,
      updated_at = excluded.updated_at
  `).run(encryptedValue, iv, authTag);

  // 写入运行内存
  process.appApiKey = apiKey.trim();

  res.json({ success: true, message: 'API 密钥已保存' });
});

/**
 * GET /api/admin/teachers
 * 教师账号列表
 */
router.get('/teachers', (req, res) => {
  const db = getDb();
  const teachers = db.prepare(
    `SELECT id, username, real_name, status, managed_class_ids, created_at
     FROM users WHERE role = 'teacher' ORDER BY id`
  ).all();
  res.json(teachers);
});

/**
 * POST /api/admin/teachers
 * 创建教师账号
 */
router.post('/teachers', (req, res) => {
  const { username, password, realName, managedClassIds } = req.body;
  if (!username || !password || !realName) {
    return res.status(400).json({ error: '用户名、密码和姓名不能为空' });
  }

  const db = getDb();
  try {
    db.prepare(`
      INSERT INTO users (username, password_hash, real_name, role, managed_class_ids, status)
      VALUES (?, ?, ?, 'teacher', ?, 'active')
    `).run(username, password, realName, JSON.stringify(managedClassIds || []));
    res.json({ success: true });
  } catch (err) {
    if (err.message?.includes('UNIQUE')) {
      return res.status(409).json({ error: '用户名已存在' });
    }
    throw err;
  }
});

/**
 * PUT /api/admin/teachers/:teacherId/toggle-status
 * 启用/禁用教师账号
 */
router.put('/teachers/:teacherId/toggle-status', (req, res) => {
  const db = getDb();
  const teacher = db.prepare("SELECT id, status FROM users WHERE id = ? AND role = 'teacher'").get(Number(req.params.teacherId));
  if (!teacher) return res.status(404).json({ error: '教师不存在' });

  const newStatus = teacher.status === 'active' ? 'disabled' : 'active';
  db.prepare('UPDATE users SET status = ? WHERE id = ?').run(newStatus, teacher.id);
  res.json({ success: true, status: newStatus });
});

/**
 * PUT /api/admin/password
 * 修改管理员密码
 */
router.put('/password', (req, res) => {
  const { oldPassword, newPassword } = req.body;
  if (!oldPassword || !newPassword) {
    return res.status(400).json({ error: '旧密码和新密码不能为空' });
  }

  const db = getDb();
  const admin = db.prepare("SELECT password_hash FROM users WHERE id = ? AND role = 'admin'").get(req.user.id);
  if (!admin) return res.status(404).json({ error: '管理员账号异常' });

  if (admin.password_hash !== oldPassword) {
    return res.status(403).json({ error: '旧密码错误' });
  }

  if (newPassword.length < 6) {
    return res.status(400).json({ error: '新密码长度不能少于 6 位' });
  }

  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(newPassword, req.user.id);
  res.json({ success: true });
});

export default router;
