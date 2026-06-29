/* ============================================================
   Claw 智学系统 — 前端 API 层
   ============================================================ */

const API_BASE = '/api';

/**
 * 从 localStorage 恢复 token
 */
function getToken() {
  return localStorage.getItem('zhixue_token');
}

/**
 * 保存 token
 */
function setToken(token) {
  localStorage.setItem('zhixue_token', token);
}

/**
 * 清除 token（登出）
 */
function clearToken() {
  localStorage.removeItem('zhixue_token');
  localStorage.removeItem('zhixue_user');
}

/**
 * 保存用户信息
 */
function setUser(user) {
  localStorage.setItem('zhixue_user', JSON.stringify(user));
}

/**
 * 获取当前用户
 */
function getUser() {
  try {
    return JSON.parse(localStorage.getItem('zhixue_user'));
  } catch {
    return null;
  }
}

/**
 * 通用 fetch 包装
 */
async function request(path, options = {}) {
  const token = getToken();
  const headers = {
    'Content-Type': 'application/json',
    ...options.headers,
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  // 如果是 FormData（文件上传），不要设置 Content-Type
  if (options.body instanceof FormData) {
    delete headers['Content-Type'];
  }

  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers,
    });
  } catch (err) {
    // 网络错误（服务器未启动、断网等）
    if (err.message === 'Failed to fetch' || err.name === 'TypeError') {
      throw new Error('无法连接到服务器，请检查服务是否已启动');
    }
    throw new Error('网络请求失败，请检查网络连接');
  }

  if (res.status === 401 && !path.startsWith('/auth/')) {
    clearToken();
    window.location.href = '/login.html?reason=expired';
    throw new Error('登录已过期，请重新登录');
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error('服务器响应异常，请稍后重试');
  }

  if (!res.ok) {
    throw new Error(data.error || `请求失败（错误码 ${res.status}）`);
  }

  return data;
}

/**
 * 登录
 */
async function login(username, password, role = 'student') {
  const data = await request('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password, role }),
  });

  setToken(data.token);
  setUser(data.user);
  return data.user;
}

/**
 * 获取当前用户信息
 */
async function fetchMe() {
  const data = await request('/auth/me');
  setUser(data);
  return data;
}

/**
 * 检查是否已登录，未登录跳转
 */
function requireAuth() {
  const token = getToken();
  const user = getUser();
  if (!token || !user) {
    window.location.href = '/login.html';
    return null;
  }
  return user;
}

/* ===== 学生端 API ===== */

const student = {
  /** 获取知识地图列表 */
  maps: () => request('/student/maps'),

  /** 获取星空图数据 */
  starmap: (mapId) => request(`/student/maps/${mapId}/starmap`),

  /** 获取下一道题 */
  nextQuestion: (nodeId) => request(`/student/nodes/${nodeId}/question`),

  /** 提交答案 */
  answer: (data) => request('/student/answer', {
    method: 'POST',
    body: JSON.stringify(data),
  }),

  /** AI 帮加练 */
  aiAssist: (nodeId) => request('/student/ai-assist', {
    method: 'POST',
    body: JSON.stringify({ nodeId }),
  }),

  /** 获取节点统计 */
  nodeStats: (nodeId) => request(`/student/nodes/${nodeId}/stats`),

  /** 答题回顾 */
  reviewQuestions: (nodeId) => request(`/student/nodes/${nodeId}/review`),

  /** 设置节点出题难度 */
  setDifficulty: (nodeId, difficulty) => request('/student/nodes/' + nodeId + '/set-difficulty', {
    method: 'POST',
    body: JSON.stringify({ difficulty }),
  }),

  /** 获取综合评价 */
  evaluation: () => request('/student/evaluation'),

  /** 获取当前有效任务状态 */
  taskStatus: () => request('/student/task/status'),
};

/* ===== 教师端 API ===== */

const teacher = {
  /** 下载模板 */
  downloadTemplate() {
    const token = getToken();
    window.open(`${API_BASE}/teacher/template/download?token=${token}`, '_blank');
  },

  /** 上传文件到现有地图 */
  uploadOld: async (mapId, file) => {
    const formData = new FormData();
    formData.append('file', file);
    return request(`/teacher/maps/${mapId}/upload`, {
      method: 'POST',
      body: formData,
    });
  },

  /** 上传 Excel 创建新地图 */
  uploadNew: async (file, name, subject) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('name', name);
    formData.append('subject', subject);
    return request('/teacher/upload', {
      method: 'POST',
      body: formData,
    });
  },

  /** 知识地图列表 */
  maps: () => request('/teacher/maps'),

  /** 地图节点 */
  nodes: (mapId) => request(`/teacher/maps/${mapId}/nodes`),

  /** 地图边（图谱用） */
  edges: (mapId) => request(`/teacher/maps/${mapId}/edges`),

  /** 班级列表 */
  classes: () => request('/teacher/classes'),

  /** 创建新班级 */
  createClass: (data) => request('/teacher/classes', {
    method: 'POST',
    body: JSON.stringify(data),
  }),

  /** 删除班级 */
  deleteClass: (classId) => request(`/teacher/classes/${classId}`, {
    method: 'DELETE',
  }),

  /** 下载学生导入 Excel 模板 */
  downloadStudentTemplate() {
    const token = getToken();
    window.open(`${API_BASE}/teacher/template/student?token=${token}`, '_blank');
  },

  /** 通过 Excel 批量导入学生 */
  uploadStudentExcel: async (classId, file) => {
    const formData = new FormData();
    formData.append('file', file);
    return request(`/teacher/classes/${classId}/students/upload`, {
      method: 'POST',
      body: formData,
    });
  },

  /** 班级学生列表（含聚合统计） */
  classStudents: (classId) => request(`/teacher/classes/${classId}/students`),

  /** 批量导入学生 */
  batchImportStudents: (classId, students) => request(`/teacher/classes/${classId}/students`, {
    method: 'POST',
    body: JSON.stringify({ students }),
  }),

  /** 批量删除学生 */
  batchDeleteStudents: (classId, studentIds) => request(`/teacher/classes/${classId}/students`, {
    method: 'DELETE',
    body: JSON.stringify({ studentIds }),
  }),

  /** 修改单个学生 */
  updateStudent: (studentId, data) => request(`/teacher/students/${studentId}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  }),

  /** 任务列表 */
  tasks: () => request('/teacher/tasks'),

  /** 创建任务 */
  createTask: (data) => request('/teacher/tasks', {
    method: 'POST',
    body: JSON.stringify(data),
  }),

  /** 删除任务 */
  deleteTask: (taskId) => request(`/teacher/tasks/${taskId}`, {
    method: 'DELETE',
  }),

  /** 恢复已归档任务 */
  restoreTask: (taskId, data) => request(`/teacher/tasks/${taskId}/restore`, {
    method: 'POST',
    body: JSON.stringify(data),
  }),

  /** 看板 SSE 端点 URL（供 EventSource 使用） */
  dashboardStreamUrl: (classId) => `${API_BASE}/teacher/classes/${classId}/dashboard/stream`,

  /** 节点学生统计（看板节点详情用） */
  nodeStudentStats: (nodeId, classId) => request(`/teacher/nodes/${nodeId}/student-stats?classId=${classId}`),

  /** 阶段统计 — 班级的地图列表 */
  phaseMaps: (classId) => request(`/teacher/classes/${classId}/phase`),

  /** 阶段统计 — 某地图下的学生列表 */
  phaseStudents: (classId, mapId) => request(`/teacher/classes/${classId}/phase?mapId=${mapId}`),

  /** 阶段统计 — 单个学生详情 */
  phaseStudentDetail: (classId, studentId) => request(`/teacher/classes/${classId}/phase/student/${studentId}`),
};

/* ===== 管理员 API ===== */

const admin = {
  /** API 密钥是否已配置 */
  apiKeyStatus: () => request('/admin/settings/api-key/status'),

  /** 保存 API 密钥 */
  saveApiKey: (apiKey) => request('/admin/settings/api-key', {
    method: 'POST',
    body: JSON.stringify({ apiKey }),
  }),

  /** 教师列表 */
  teachers: () => request('/admin/teachers'),

  /** 创建教师 */
  createTeacher: (data) => request('/admin/teachers', {
    method: 'POST',
    body: JSON.stringify(data),
  }),

  /** 启用/禁用教师 */
  toggleTeacher: (teacherId) => request(`/admin/teachers/${teacherId}/toggle-status`, {
    method: 'PUT',
  }),

  /** 修改管理员密码 */
  changePassword: (oldPassword, newPassword) => request('/admin/password', {
    method: 'PUT',
    body: JSON.stringify({ oldPassword, newPassword }),
  }),
};

/* ===== 登出 ===== */

function logout() {
  clearToken();
  window.location.href = '/login.html';
}
