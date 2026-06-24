/**
 * JWT 认证中间件
 */
import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || 'zhixue-dev-secret-key';

/**
 * 生成 JWT token
 */
export function signToken(user) {
  return jwt.sign(
    {
      id: user.id,
      role: user.role,
      classId: user.class_id,
      managedClassIds: user.managed_class_ids,
    },
    JWT_SECRET,
    { expiresIn: '7d' },
  );
}

/**
 * 认证中间件 — 验证 JWT
 */
export function authenticate(req, res, next) {
  // 从 cookie、header 或 query 参数获取 token
  const token = req.cookies?.token || req.headers.authorization?.replace('Bearer ', '') || req.query.token;

  if (!token) {
    return res.status(401).json({ error: '未登录' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch {
    return res.status(401).json({ error: '登录已过期，请重新登录' });
  }
}

/**
 * 角色守卫 — 仅允许指定角色的用户访问
 */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: '未登录' });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: '无权限' });
    }
    next();
  };
}

/**
 * 班级守卫 — 确保教师只访问自己班级的数据
 */
export function requireClassAccess(req, res, next) {
  if (!req.user) return res.status(401).json({ error: '未登录' });

  // admin 可以访问所有班级
  if (req.user.role === 'admin') return next();

  // teacher 只能访问 managedClassIds 中的班级
  if (req.user.role === 'teacher') {
    const targetClassId = Number(req.params.classId) || Number(req.body.classId);
    const managedIds = JSON.parse(req.user.managedClassIds || '[]');
    if (targetClassId && !managedIds.includes(targetClassId)) {
      return res.status(403).json({ error: '无权访问该班级数据' });
    }
    return next();
  }

  // student 只能访问自己的数据
  if (req.user.role === 'student') {
    return next();
  }

  return res.status(403).json({ error: '无权限' });
}
