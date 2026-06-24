/**
 * 认证路由
 */
import { Router } from 'express';
import { signToken, authenticate } from '../middlewares/auth.js';
import { getDb } from '../db/index.js';

const router = Router();

/**
 * POST /api/auth/login
 * 统一登录
 */
router.post('/login', (req, res) => {
  const { username, password, role } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: '用户名和密码不能为空' });
  }

  const db = getDb();
  let user;
  try {
    user = db.prepare(
      `SELECT * FROM users WHERE username = ? AND role = ? AND status = 'active'`
    ).get(username, role || 'student');
  } catch (err) {
    if (err.message?.includes('no such table')) {
      return res.status(500).json({ error: '系统尚未初始化，请联系管理员' });
    }
    return res.status(500).json({ error: '服务器繁忙，请稍后重试' });
  }

  if (!user) {
    return res.status(401).json({ error: '用户不存在或被禁用' });
  }

  // 开发环境：明文密码对比（生产环境应使用 bcrypt）
  if (password !== user.password_hash) {
    return res.status(401).json({ error: '密码错误' });
  }

  const token = signToken(user);

  res.json({
    token,
    user: {
      id: user.id,
      username: user.username,
      realName: user.real_name,
      role: user.role,
      classId: user.class_id,
      studentNumber: user.student_number,
    },
  });
});

/**
 * GET /api/auth/me
 * 获取当前用户信息
 */
router.get('/me', authenticate, (req, res) => {
  const db = getDb();
  const user = db.prepare(
    `SELECT u.*, c.class_name, c.grade
     FROM users u
     LEFT JOIN classes c ON u.class_id = c.id
     WHERE u.id = ?`
  ).get(req.user.id);

  if (!user) {
    return res.status(404).json({ error: '用户不存在' });
  }

  res.json({
    id: user.id,
    username: user.username,
    realName: user.real_name,
    role: user.role,
    classId: user.class_id,
    className: user.class_name,
    grade: user.grade,
    studentNumber: user.student_number,
  });
});

export default router;
