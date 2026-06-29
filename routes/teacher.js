/**
 * 教师端路由
 */
import { Router } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { authenticate, requireRole } from '../middlewares/auth.js';
import { getDb, transaction } from '../db/index.js';
import { importFromTemplate, parseExcelTemplate } from '../services/importPipeline.js';
import { parseOptions, extractOptionsFromStem } from '../utils/options.js';
import { stemHash } from '../utils/hash.js';
import { exportTemplate } from '../services/templateExporter.js';
import XLSX from 'xlsx';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const router = Router();

// 所有教师路由都需要认证 + teacher 角色
router.use(authenticate, requireRole('teacher', 'admin'));

/**
 * GET /api/teacher/template/download
 * 下载 Excel 题库模板
 */
router.get('/template/download', (req, res) => {
  const outputPath = path.resolve(__dirname, '..', 'temp-template.xlsx');
  exportTemplate(outputPath);

  res.download(outputPath, '题库模板.xlsx', (err) => {
    if (err) {
      console.error('模板下载失败:', err.message);
    }
    // 下载完成后删除临时文件
    try { fs.unlinkSync(outputPath); } catch {}
  });
});

/**
 * POST /api/teacher/maps/:mapId/upload
 * 上传题库模板文件
 */
/**
 * POST /api/teacher/upload
 * 上传 Excel 创建新知识地图
 */
router.post('/upload', (req, res) => {
  if (!req.files?.file) {
    return res.status(400).json({ error: '请上传文件' });
  }
  const { name, subject } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ error: '请输入知识地图名称' });
  }
  if (!subject) {
    return res.status(400).json({ error: '请选择学科' });
  }
  const mapName = name.trim();
  const db = getDb();
  const existing = db.prepare('SELECT id FROM knowledge_maps WHERE name = ?').get(mapName);
  if (existing) {
    return res.status(409).json({ error: '知识地图同名，请修改地图名称！' });
  }
  const file = req.files.file;
  const ext = path.extname(file.name).toLowerCase();
  if (ext !== '.xlsx') return res.status(400).json({ error: '仅支持 .xlsx 格式文件' });
  const tempPath = path.resolve(__dirname, '..', 'temp-upload-' + Date.now() + '.xlsx');
  try { fs.writeFileSync(tempPath, file.data); } catch { return res.status(500).json({ error: '文件保存失败' }); }
  const mapResult = db.prepare('INSERT INTO knowledge_maps (name, subject, created_by) VALUES (?, ?, ?)').run(mapName, subject, req.user.id);
  const newMapId = mapResult.lastInsertRowid;
  const result = importFromTemplate(Number(newMapId), tempPath);
  try { fs.unlinkSync(tempPath); } catch {}
  res.json({
    success: true, mapId: Number(newMapId), mapName,
    report: { total: result.total, imported: result.imported, skipped: result.skipped,
      nodesCreated: result.nodesCreated, nodesMatched: result.nodesMatched },
    errors: result.errors.slice(0, 20),
    warnings: result.warnings || [],
  });
});


router.post('/maps/:mapId/upload', (req, res) => {
  const { mapId } = req.params;

  // 检查是否有上传文件
  if (!req.files?.file) {
    return res.status(400).json({ error: '请上传文件' });
  }

  const file = req.files.file;
  const ext = path.extname(file.name).toLowerCase();

  if (ext !== '.xlsx') {
    return res.status(400).json({ error: '仅支持 .xlsx 格式文件' });
  }

  // 保存上传文件到临时目录
  const tempPath = path.resolve(__dirname, '..', `temp-upload-${Date.now()}.xlsx`);
  try {
    fs.writeFileSync(tempPath, file.data);
  } catch (err) {
    return res.status(500).json({ error: '文件保存失败' });
  }

  // 执行导入管线
  const result = importFromTemplate(Number(mapId), tempPath);

  // 删除临时文件
  try { fs.unlinkSync(tempPath); } catch {}

  res.json({
    success: result.errors.length === 0,
    report: {
      total: result.total,
      imported: result.imported,
      skipped: result.skipped,
      nodesCreated: result.nodesCreated,
      nodesMatched: result.nodesMatched,
    },
    errors: result.errors.slice(0, 20), // 最多返回 20 条错误
    warnings: result.warnings || [],
  });
});

/**
 * POST /api/teacher/maps/:mapId/repair-options
 * 修复已导入题目的空选项 — 重新从上传的 Excel 中提取选项列并更新
 * 仅更新 options_json 为 '[]' 且非判断题的题目
 */
router.post('/maps/:mapId/repair-options', (req, res) => {
  const { mapId } = req.params;
  if (!req.files?.file) {
    return res.status(400).json({ error: '请上传文件' });
  }
  const ext = path.extname(req.files.file.name).toLowerCase();
  if (ext !== '.xlsx') return res.status(400).json({ error: '仅支持 .xlsx 格式文件' });
  const tempPath = path.resolve(__dirname, '..', `temp-repair-${Date.now()}.xlsx`);
  try { fs.writeFileSync(tempPath, req.files.file.data); } catch { return res.status(500).json({ error: '文件保存失败' }); }
  const { rows, errors: parseErrors } = parseExcelTemplate(tempPath);
  try { fs.unlinkSync(tempPath); } catch {}
  if (parseErrors.length > 0) {
    return res.status(400).json({ error: '文件解析失败', details: parseErrors.slice(0, 10) });
  }
  const db = getDb();
  const report = { total: rows.length, repaired: 0, skipped: 0, errors: [], warnings: [] };
  for (const row of rows) {
    try {
      const hash = stemHash(row.stem);
      const existing = db.prepare(
        `SELECT id, q_type, options_json FROM question_bank_items WHERE map_id = ? AND stem_hash = ? AND q_type IN ('single_choice', 'multi_choice') AND (options_json = '[]' OR options_json IS NULL OR options_json = '')`
      ).get(Number(mapId), hash);
      if (!existing) { report.skipped++; continue; }
      const { options: parsedOpts, needsReview } = parseOptions(row.type, row.stem, row.optionsCell || '');
      if (parsedOpts.length > 0) {
        db.prepare(`UPDATE question_bank_items SET options_json = ? WHERE id = ?`).run(JSON.stringify(parsedOpts), existing.id);
        report.repaired++;
        if (needsReview) {
          report.warnings.push({ row: row._excelRow, reason: '选项已更新但提取不完全，请审核' });
        }
      } else {
        report.skipped++;
        report.warnings.push({ row: row._excelRow, reason: '选项提取仍为空，跳过' });
      }
    } catch (err) {
      report.errors.push({ row: row._excelRow, reason: err.message });
    }
  }
  res.json(report);
});

/**
 * GET /api/teacher/maps
 * 获取教师的知识地图列表
 */
router.get('/maps', (req, res) => {
  const db = getDb();

  let maps;
  if (req.user.role === 'admin') {
    maps = db.prepare('SELECT * FROM knowledge_maps ORDER BY created_at DESC').all();
  } else {
    // teacher 只能看到自己创建的地图
    maps = db.prepare(`
      SELECT km.* FROM knowledge_maps km
      WHERE km.created_by = ?
      ORDER BY km.created_at DESC
    `).all(req.user.id);
  }

  res.json(maps);
});

/**
 * GET /api/teacher/maps/:mapId/nodes
 * 获取地图的知识节点（含题目统计）
 */
router.get('/maps/:mapId/nodes', (req, res) => {
  const db = getDb();
  const { mapId } = req.params;

  const nodes = db.prepare(`
    SELECT
      n.*,
      (SELECT COUNT(*) FROM question_bank_items WHERE node_id = n.id) AS question_count,
      (SELECT COUNT(*) FROM knowledge_edges WHERE source_id = n.id OR target_id = n.id) AS edge_count
    FROM knowledge_nodes n
    WHERE n.map_id = ?
    ORDER BY n.chapter, n.sort_order
  `).all(Number(mapId));

  res.json(nodes);
});

/**
 * GET /api/teacher/maps/:mapId/edges
 * 获取知识图谱的边
 */
router.get('/maps/:mapId/edges', (req, res) => {
  const db = getDb();
  const edges = db.prepare(
    'SELECT id, source_id, target_id FROM knowledge_edges WHERE map_id = ?'
  ).all(Number(req.params.mapId));
  res.json(edges);
});

/**
 * GET /api/teacher/classes
 * 获取班级列表
 */
router.get('/classes', (req, res) => {
  const db = getDb();

  let classes;
  if (req.user.role === 'admin') {
    classes = db.prepare(`
      SELECT c.*, COALESCE(km.name, '未关联') AS map_name,
        (SELECT COUNT(*) FROM users WHERE class_id = c.id AND role = 'student') AS student_count
      FROM classes c
      LEFT JOIN knowledge_maps km ON c.map_id = km.id
      ORDER BY c.grade DESC, c.class_name
    `).all();
  } else {
    // 从数据库读取最新的 managed_class_ids（JWT 可能过期）
    const userRow = db.prepare('SELECT managed_class_ids FROM users WHERE id = ?').get(req.user.id);
    const managedIds = JSON.parse(userRow?.managed_class_ids || '[]');
    if (managedIds.length === 0) return res.json([]);
    const placeholders = managedIds.map(() => '?').join(',');
    classes = db.prepare(`
      SELECT c.*, COALESCE(km.name, '未关联') AS map_name,
        (SELECT COUNT(*) FROM users WHERE class_id = c.id AND role = 'student') AS student_count
      FROM classes c
      LEFT JOIN knowledge_maps km ON c.map_id = km.id
      WHERE c.id IN (${placeholders})
      ORDER BY c.grade DESC, c.class_name
    `).all(...managedIds);
  }

  res.json(classes);
});

/**
 * POST /api/teacher/classes
 * 创建新班级
 */
router.post('/classes', (req, res) => {
  const db = getDb();
  const { grade, className } = req.body;

  if (!grade?.trim() || !className?.trim()) {
    return res.status(400).json({ error: '请填写年级和班级名称' });
  }

  // 校验班级名是否重复（同年级内）
  const existing = db.prepare(
    'SELECT id FROM classes WHERE class_name = ? AND grade = ?'
  ).get(className.trim(), grade.trim());
  if (existing) return res.status(409).json({ error: '该年级下已存在同名班级' });

  const result = db.prepare(
    'INSERT INTO classes (grade, class_name) VALUES (?, ?)'
  ).run(grade.trim(), className.trim());

  // 如果教师不是 admin，自动将新班级加入 managed_class_ids
  if (req.user.role !== 'admin') {
    const user = db.prepare('SELECT managed_class_ids FROM users WHERE id = ?').get(req.user.id);
    const ids = JSON.parse(user?.managed_class_ids || '[]');
    if (!ids.includes(Number(result.lastInsertRowid))) {
      ids.push(Number(result.lastInsertRowid));
      db.prepare('UPDATE users SET managed_class_ids = ? WHERE id = ?').run(JSON.stringify(ids), req.user.id);
    }
  }

  res.json({ success: true, classId: Number(result.lastInsertRowid) });
});

/**
 * DELETE /api/teacher/classes/:classId
 * 删除班级
 */
router.delete('/classes/:classId', (req, res) => {
  const { classId } = req.params;
  const db = getDb();

  const classExists = db.prepare('SELECT id FROM classes WHERE id = ?').get(Number(classId));
  if (!classExists) return res.status(404).json({ error: '班级不存在' });

  db.exec('PRAGMA foreign_keys = OFF');
  // 清理关联数据
  db.prepare('DELETE FROM answer_records WHERE class_id = ?').run(Number(classId));
  db.prepare('DELETE FROM student_evaluations WHERE class_id = ?').run(Number(classId));
  db.prepare('DELETE FROM tasks WHERE class_id = ?').run(Number(classId));
  // 删除该班级下的所有学生
  const studentIds = db.prepare('SELECT id FROM users WHERE class_id = ? AND role = ?').all(Number(classId), 'student').map(r => r.id);
  if (studentIds.length > 0) {
    const ph = studentIds.map(() => '?').join(',');
    db.prepare(`DELETE FROM student_node_stats WHERE user_id IN (${ph})`).run(...studentIds);
    db.prepare(`DELETE FROM student_ai_questions WHERE user_id IN (${ph})`).run(...studentIds);
    db.prepare(`DELETE FROM node_explore_sessions WHERE user_id IN (${ph})`).run(...studentIds);
    db.prepare(`DELETE FROM users WHERE id IN (${ph})`).run(...studentIds);
  }
  db.prepare('DELETE FROM classes WHERE id = ?').run(Number(classId));
  db.exec('PRAGMA foreign_keys = ON');

  res.json({ success: true });
});

/**
 * GET /api/teacher/template/student
 * 下载学生导入 Excel 模板
 */
router.get('/template/student', (req, res) => {
  const wb = XLSX.utils.book_new();
  const data = [['学号', '姓名']];
  data.push(['G2024001', '张三']);
  data.push(['G2024002', '李四']);
  const ws = XLSX.utils.aoa_to_sheet(data);
  ws['!cols'] = [{ wch: 20 }, { wch: 15 }];
  XLSX.utils.book_append_sheet(wb, ws, '学生导入');
  const outputPath = path.resolve(__dirname, '..', 'temp-student-template.xlsx');
  XLSX.writeFile(wb, outputPath);
  res.download(outputPath, '学生导入模板.xlsx', (err) => {
    if (err) console.error('模板下载失败:', err.message);
    try { fs.unlinkSync(outputPath); } catch {}
  });
});

/**
 * POST /api/teacher/classes/:classId/students/upload
 * 通过 Excel 批量导入学生
 */
router.post('/classes/:classId/students/upload', (req, res) => {
  const { classId } = req.params;

  if (!req.files?.file) {
    return res.status(400).json({ error: '请上传文件' });
  }

  const file = req.files.file;
  const ext = path.extname(file.name).toLowerCase();
  if (ext !== '.xlsx') return res.status(400).json({ error: '仅支持 .xlsx 格式文件' });

  const db = getDb();
  const classExists = db.prepare('SELECT id FROM classes WHERE id = ?').get(Number(classId));
  if (!classExists) return res.status(404).json({ error: '班级不存在' });

  const tempPath = path.resolve(__dirname, '..', 'temp-student-upload-' + Date.now() + '.xlsx');
  try { fs.writeFileSync(tempPath, file.data); } catch { return res.status(500).json({ error: '文件保存失败' }); }

  let rows;
  try {
    const wb = XLSX.readFile(tempPath);
    const ws = wb.Sheets[wb.SheetNames[0]];
    rows = XLSX.utils.sheet_to_json(ws, { header: 1 });
  } catch (err) {
    try { fs.unlinkSync(tempPath); } catch {}
    return res.status(400).json({ error: '文件解析失败: ' + err.message });
  }
  try { fs.unlinkSync(tempPath); } catch {}

  const results = { imported: 0, skipped: 0, errors: [] };
  for (let i = 1; i < rows.length; i++) {
    const sn = String(rows[i][0] || '').trim();
    const name = String(rows[i][1] || '').trim();
    if (!sn || !name) { results.skipped++; continue; }
    const username = 's' + sn;
    try {
      db.prepare(`
        INSERT INTO users (username, password_hash, real_name, role, class_id, student_number)
        VALUES (?, ?, ?, 'student', ?, ?)
      `).run(username, '123456', name, Number(classId), sn);
      results.imported++;
    } catch (err) {
      if (err.message?.includes('UNIQUE')) {
        results.skipped++;
        results.errors.push(`学号 ${sn} 已存在`);
      } else {
        results.skipped++;
        results.errors.push(`导入失败 ${sn}: ${err.message}`);
      }
    }
  }

  res.json(results);
});

/**
 * GET /api/teacher/nodes/:nodeId/questions
 * 获取某节点下的所有题目（含完整字段）
 */
router.get('/nodes/:nodeId/questions', (req, res) => {
  const db = getDb();
  const { nodeId } = req.params;

  const questions = db.prepare(`
    SELECT id, q_type, difficulty, stem, answer,
           analysis, explanation, extension, source_tag, sort_order,
           options_json
    FROM question_bank_items
    WHERE node_id = ?
    ORDER BY sort_order ASC, id ASC
  `).all(Number(nodeId));

  // 解析 options_json
  // 共享函数用于从 options_json 或 stem 回退提取选项
  function resolveQuestionOptions(q) {
    try {
      const opts = JSON.parse(q.options_json || '[]');
      if (opts.length > 0) return opts;
    } catch {}
    // 回退：从题干提取（兼容旧数据或选项为空的情况）
    if (q.stem) {
      return extractOptionsFromStem(q.stem);
    }
    return [];
  }

  for (const q of questions) {
    q.options = resolveQuestionOptions(q);
  }

  res.json(questions);
});

/**
 * PUT /api/teacher/questions/:questionId
 * 更新单道题目（教师编辑）
 */
router.put('/questions/:questionId', (req, res) => {
  const db = getDb();
  const { questionId } = req.params;
  const { difficulty, stem, answer, analysis, explanation, extension, options } = req.body;

  // 校验必填
  if (!stem?.trim()) return res.status(400).json({ error: '题目内容不能为空' });
  if (!answer?.trim()) return res.status(400).json({ error: '答案不能为空' });

  // 校验题目存在
  const existing = db.prepare(
    `SELECT id, node_id, stem_hash, options_json, q_type, difficulty, stem FROM question_bank_items WHERE id = ?`
  ).get(Number(questionId));
  if (!existing) return res.status(404).json({ error: '题目不存在' });

  // 难度校验
  const validDifficulties = ['容易', '中等', '困难'];
  if (difficulty && !validDifficulties.includes(difficulty)) {
    return res.status(400).json({ error: '难度值无效，仅允许 容易/中等/困难' });
  }

  // 解析选项
  let optionsJson = existing.options_json;
  if (options !== undefined) {
    const parsed = parseOptions(existing.q_type, stem, options);
    optionsJson = JSON.stringify(parsed.options);
  }

  // 更新
  db.prepare(`
    UPDATE question_bank_items SET
      difficulty = ?,
      stem = ?,
      answer = ?,
      analysis = ?,
      explanation = ?,
      extension = ?,
      options_json = ?
    WHERE id = ?
  `).run(
    difficulty || existing.difficulty,
    stem.trim(),
    answer.trim(),
    (analysis || '').trim(),
    (explanation || '').trim(),
    (extension || '').trim(),
    optionsJson,
    Number(questionId),
  );

  res.json({ success: true, id: Number(questionId) });
});



/**
 * DELETE /api/teacher/maps/:mapId
 * 删除知识地图
 */
router.delete('/maps/:mapId', (req, res) => {
  const mid = Number(req.params.mapId);
  const db = getDb();
  const map = db.prepare('SELECT id FROM knowledge_maps WHERE id = ?').get(mid);
  if (!map) return res.status(404).json({ error: '知识地图不存在' });

  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('DELETE FROM answer_records WHERE question_id IN (SELECT id FROM question_bank_items WHERE map_id = ?)').run(mid);
  db.prepare('DELETE FROM student_evaluations WHERE map_id = ?').run(mid);
  db.prepare('DELETE FROM student_ai_questions WHERE node_id IN (SELECT id FROM knowledge_nodes WHERE map_id = ?)').run(mid);
  db.prepare('DELETE FROM student_node_stats WHERE node_id IN (SELECT id FROM knowledge_nodes WHERE map_id = ?)').run(mid);
  db.prepare('DELETE FROM node_explore_sessions WHERE node_id IN (SELECT id FROM knowledge_nodes WHERE map_id = ?)').run(mid);
  db.prepare('DELETE FROM question_bank_items WHERE map_id = ?').run(mid);
  db.prepare('DELETE FROM knowledge_edges WHERE map_id = ?').run(mid);
  db.prepare('DELETE FROM classes WHERE map_id = ?').run(mid);
  db.prepare("UPDATE tasks SET status = 'cancelled' WHERE map_id = ?").run(mid);
  db.prepare('DELETE FROM knowledge_nodes WHERE map_id = ?').run(mid);
  db.prepare('DELETE FROM knowledge_maps WHERE id = ?').run(mid);
  db.exec('PRAGMA foreign_keys = ON');

  res.json({ success: true });
});

// ===== 批量导入/删除学生 =====

/**
 * GET /api/teacher/classes/:classId/students
 * 班级学生列表（含聚合统计）
 */
router.get('/classes/:classId/students', (req, res) => {
  const db = getDb();
  const { classId } = req.params;

  const totalNodes = db.prepare(
    `SELECT COUNT(*) AS cnt FROM knowledge_nodes n
     JOIN classes c ON n.map_id = c.map_id WHERE c.id = ?`
  ).get(Number(classId)).cnt;

  const students = db.prepare(`
    SELECT u.id, u.username, u.student_number, u.real_name, u.status, u.created_at,
      COALESCE(sns.total_answered, 0) AS total_answered,
      COALESCE(sns.total_correct, 0) AS total_correct,
      COALESCE(sns.mastered, 0) AS mastered_count
    FROM users u
    LEFT JOIN (
      SELECT user_id,
        SUM(total_answered) AS total_answered,
        SUM(total_correct) AS total_correct,
        SUM(CASE WHEN mastered = 1 THEN 1 ELSE 0 END) AS mastered
      FROM student_node_stats
      GROUP BY user_id
    ) sns ON sns.user_id = u.id
    WHERE u.class_id = ? AND u.role = 'student'
    ORDER BY u.student_number
  `).all(Number(classId));

  res.json({ totalNodes, students });
});

/**
 * POST /api/teacher/classes/:classId/students
 * 批量导入学生
 */
router.post('/classes/:classId/students', (req, res) => {
  const db = getDb();
  const { classId } = req.params;
  const { students } = req.body;

  if (!Array.isArray(students) || students.length === 0) {
    return res.status(400).json({ error: '请提供学生列表' });
  }

  const results = { imported: 0, skipped: 0, errors: [] };

  // 校验班级存在
  const classExists = db.prepare('SELECT id FROM classes WHERE id = ?').get(Number(classId));
  if (!classExists) return res.status(404).json({ error: '班级不存在' });

  for (const s of students) {
    if (!s.studentNumber || !s.realName) {
      results.skipped++;
      results.errors.push(`学号或姓名为空: ${JSON.stringify(s)}`);
      continue;
    }
    const username = 's' + s.studentNumber;
    // 用 bcrypt 简单哈希 — 这里用明文 123456 存，生产环境应使用 bcrypt
    // 但为了与现有 seed 数据一致，直接用固定 hash
    const passwordHash = '123456';

    try {
      db.prepare(`
        INSERT INTO users (username, password_hash, real_name, role, class_id, student_number)
        VALUES (?, ?, ?, 'student', ?, ?)
      `).run(username, passwordHash, s.realName.trim(), Number(classId), s.studentNumber.trim());
      results.imported++;
    } catch (err) {
      if (err.message?.includes('UNIQUE')) {
        results.skipped++;
        results.errors.push(`学号 ${s.studentNumber} 已存在`);
      } else {
        results.skipped++;
        results.errors.push(`导入失败 ${s.studentNumber}: ${err.message}`);
      }
    }
  }

  res.json(results);
});

/**
 * DELETE /api/teacher/classes/:classId/students
 * 批量删除学生
 */
router.delete('/classes/:classId/students', (req, res) => {
  const db = getDb();
  const { classId } = req.params;
  const { studentIds } = req.body;

  if (!Array.isArray(studentIds) || studentIds.length === 0) {
    return res.status(400).json({ error: '请提供学生 ID 列表' });
  }

  // 校验学生属于该班级
  const validIds = studentIds.filter(id => {
    const s = db.prepare('SELECT id FROM users WHERE id = ? AND class_id = ? AND role = ?').get(Number(id), Number(classId), 'student');
    return !!s;
  });

  if (validIds.length === 0) {
    return res.status(404).json({ error: '未找到有效学生' });
  }

  transaction((txDb) => {
    const placeholders = validIds.map(() => '?').join(',');
    txDb.prepare(`DELETE FROM student_node_stats WHERE user_id IN (${placeholders})`).run(...validIds);
    txDb.prepare(`DELETE FROM student_evaluations WHERE user_id IN (${placeholders})`).run(...validIds);
    txDb.prepare(`DELETE FROM student_ai_questions WHERE user_id IN (${placeholders})`).run(...validIds);
    txDb.prepare(`DELETE FROM node_explore_sessions WHERE user_id IN (${placeholders})`).run(...validIds);
    txDb.prepare(`DELETE FROM answer_records WHERE user_id IN (${placeholders})`).run(...validIds);
    txDb.prepare(`DELETE FROM users WHERE id IN (${placeholders})`).run(...validIds);
  });

  res.json({ success: true, deletedCount: validIds.length });
});

/**
 * PUT /api/teacher/students/:studentId
 * 修改单个学生信息
 */
router.put('/students/:studentId', (req, res) => {
  const db = getDb();
  const { studentId } = req.params;
  const { realName, studentNumber } = req.body;

  const existing = db.prepare('SELECT id, class_id FROM users WHERE id = ? AND role = ?').get(Number(studentId), 'student');
  if (!existing) return res.status(404).json({ error: '学生不存在' });

  if (studentNumber) {
    const dup = db.prepare('SELECT id FROM users WHERE student_number = ? AND class_id = ? AND id != ?')
      .get(studentNumber, existing.class_id, Number(studentId));
    if (dup) return res.status(409).json({ error: '该学号在本班已存在' });
  }

  const updates = [];
  const params = [];
  if (realName) { updates.push('real_name = ?'); params.push(realName.trim()); }
  if (studentNumber) { updates.push('student_number = ?'); params.push(studentNumber.trim()); }
  if (updates.length === 0) return res.status(400).json({ error: '请提供要修改的字段' });

  params.push(Number(studentId));
  db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...params);

  res.json({ success: true });
});

// ===== 任务管理 =====

/**
 * 惰性归档过期任务
 */
function archiveExpiredTasks(db) {
  db.prepare(`
    UPDATE tasks SET status = 'archived'
    WHERE status = 'active' AND replace(deadline, 'T', ' ') < datetime('now', 'localtime')
  `).run();
}

/**
 * GET /api/teacher/tasks
 * 教师的任务列表
 */
router.get('/tasks', (req, res) => {
  const db = getDb();
  archiveExpiredTasks(db);

  // 教师只看到自己创建的任务 + 所管班级的任务
  let tasks;
  if (req.user.role === 'admin') {
    tasks = db.prepare(`
      SELECT t.*, km.name AS map_name, c.grade, c.class_name
      FROM tasks t
      JOIN knowledge_maps km ON t.map_id = km.id
      JOIN classes c ON t.class_id = c.id
      ORDER BY t.created_at DESC
    `).all();
  } else {
    // 从数据库读取最新的 managed_class_ids（JWT 可能过期）
    const userRow = db.prepare('SELECT managed_class_ids FROM users WHERE id = ?').get(req.user.id);
    const managedIds = JSON.parse(userRow?.managed_class_ids || '[]');
    if (managedIds.length === 0) return res.json([]);
    const ph = managedIds.map(() => '?').join(',');
    tasks = db.prepare(`
      SELECT t.*, km.name AS map_name, c.grade, c.class_name
      FROM tasks t
      JOIN knowledge_maps km ON t.map_id = km.id
      JOIN classes c ON t.class_id = c.id
      WHERE t.class_id IN (${ph}) OR t.created_by = ?
      ORDER BY t.created_at DESC
    `).all(...managedIds, req.user.id);
  }

  res.json(tasks);
});

/**
 * POST /api/teacher/tasks
 * 创建任务
 */
router.post('/tasks', (req, res) => {
  const db = getDb();
  const { classId, mapId, deadline, title } = req.body;

  if (!classId || !mapId || !deadline) {
    return res.status(400).json({ error: '请选择班级、知识地图和截止时间' });
  }

  // 校验班级存在且归属教师管理（从数据库读取最新 managed_class_ids，JWT 可能过期）
  if (req.user.role !== 'admin') {
    const userRow = db.prepare('SELECT managed_class_ids FROM users WHERE id = ?').get(req.user.id);
    const managedIds = JSON.parse(userRow?.managed_class_ids || '[]');
    if (!managedIds.includes(Number(classId))) {
      return res.status(403).json({ error: '无权管理该班级' });
    }
  }

  // 先归档过期任务，避免过期任务阻塞新任务创建
  archiveExpiredTasks(db);

  // 校验同一个班级只能有一个有效任务（排除地图已不存在的孤儿任务）
  const activeTask = db.prepare(
    `SELECT t.id FROM tasks t
     JOIN knowledge_maps km ON t.map_id = km.id
     WHERE t.class_id = ? AND t.status = 'active'`
  ).get(Number(classId));
  if (activeTask) {
    return res.status(409).json({ error: '该班级已有一个有效任务，请先完成或取消' });
  }

  db.prepare(`
    INSERT INTO tasks (map_id, class_id, created_by, title, deadline, status)
    VALUES (?, ?, ?, ?, ?, 'active')
  `).run(Number(mapId), Number(classId), req.user.id, title || '', deadline);

  res.json({ success: true });
});

/**
 * DELETE /api/teacher/tasks/:taskId
 * 删除任务
 */
router.delete('/tasks/:taskId', (req, res) => {
  const db = getDb();
  const { taskId } = req.params;

  const task = db.prepare('SELECT id, status FROM tasks WHERE id = ?').get(Number(taskId));
  if (!task) return res.status(404).json({ error: '任务不存在' });

  db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run('cancelled', Number(taskId));

  res.json({ success: true });
});

/**
 * POST /api/teacher/tasks/:taskId/restore
 * 恢复已归档任务
 */
router.post('/tasks/:taskId/restore', (req, res) => {
  const db = getDb();
  const { taskId } = req.params;
  const { deadline, title } = req.body;

  // 归档过期任务
  archiveExpiredTasks(db);

  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(taskId));
  if (!task) return res.status(404).json({ error: '任务不存在' });

  if (task.status !== 'archived') {
    return res.status(400).json({ error: '只能恢复已归档的任务' });
  }

  // 检测指定班级是否有进行中的任务
  const activeTask = db.prepare(
    `SELECT t.id FROM tasks t
     JOIN knowledge_maps km ON t.map_id = km.id
     WHERE t.class_id = ? AND t.status = 'active' AND t.id != ?`
  ).get(task.class_id, Number(taskId));
  if (activeTask) {
    return res.status(409).json({ error: '该班级存在进行中的答题任务，无法恢复。' });
  }

  // 恢复任务（保留原 map_id 和 class_id，更新截止时间和标题）
  const updates = [];
  const params = [];
  if (deadline !== undefined) { updates.push('deadline = ?'); params.push(deadline); }
  if (title !== undefined) { updates.push('title = ?'); params.push(title); }
  updates.push("status = 'active'");
  params.push(Number(taskId));

  db.prepare(`UPDATE tasks SET ${updates.join(', ')} WHERE id = ?`).run(...params);

  res.json({ success: true, task: db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(taskId)) });
});

// ===== 阶段统计 =====

/**
 * GET /api/teacher/classes/:classId/phase
 * 班级的地图列表（有答题记录的）
 */
router.get('/classes/:classId/phase', (req, res) => {
  const db = getDb();
  const { classId } = req.params;
  const mapId = req.query.mapId;

  if (mapId) {
    // 某地图下的学生掌握列表
    const totalNodes = db.prepare(
      `SELECT COUNT(*) AS cnt FROM knowledge_nodes WHERE map_id = ?`
    ).get(Number(mapId)).cnt;

    const students = db.prepare(`
      SELECT u.id, u.student_number, u.real_name,
        COALESCE(sns.total_answered, 0) AS total_answered,
        COALESCE(sns.total_correct, 0) AS total_correct,
        COALESCE(sns.mastered, 0) AS mastered_count
      FROM users u
      LEFT JOIN (
        SELECT user_id,
          SUM(total_answered) AS total_answered,
          SUM(total_correct) AS total_correct,
          SUM(CASE WHEN mastered = 1 THEN 1 ELSE 0 END) AS mastered
        FROM student_node_stats sns2
        JOIN knowledge_nodes n ON sns2.node_id = n.id
        WHERE n.map_id = ?
        GROUP BY sns2.user_id
      ) sns ON sns.user_id = u.id
      WHERE u.class_id = ? AND u.role = 'student'
        AND sns.total_answered > 0
      ORDER BY u.student_number
    `).all(Number(mapId), Number(classId));

    return res.json({ totalNodes, students });
  }

  // 班级有答题记录的地图列表
  const maps = db.prepare(`
    SELECT DISTINCT km.id, km.name, km.subject,
      (SELECT COUNT(*) FROM knowledge_nodes WHERE map_id = km.id) AS node_count
    FROM knowledge_maps km
    JOIN knowledge_nodes n ON n.map_id = km.id
    JOIN answer_records ar ON ar.node_id = n.id
    WHERE ar.class_id = ?
    ORDER BY km.name
  `).all(Number(classId));

  res.json(maps);
});

/**
 * GET /api/teacher/classes/:classId/phase/student/:studentId
 * 单个学生详情（各节点掌握状态 + 近期答题趋势）
 */
router.get('/classes/:classId/phase/student/:studentId', (req, res) => {
  const db = getDb();
  const { classId, studentId } = req.params;

  // 各节点掌握状态
  const nodeStats = db.prepare(`
    SELECT n.knowledge_point, n.chapter,
      COALESCE(sns.total_answered, 0) AS total_answered,
      COALESCE(sns.total_correct, 0) AS total_correct,
      COALESCE(sns.weighted_rate, 0) AS weighted_rate,
      COALESCE(sns.mastered, 0) AS mastered
    FROM knowledge_nodes n
    LEFT JOIN student_node_stats sns ON sns.node_id = n.id AND sns.user_id = ?
    WHERE n.map_id = (
      SELECT map_id FROM tasks WHERE class_id = ? ORDER BY created_at DESC LIMIT 1
    )
    ORDER BY n.chapter, n.sort_order
  `).all(Number(studentId), Number(classId));

  // 近期答题趋势（最近 20 条）
  const recentAnswers = db.prepare(`
    SELECT ar.created_at, ar.is_correct, ar.difficulty, ar.q_type, ar.source_tag
    FROM answer_records ar
    WHERE ar.user_id = ?
    ORDER BY ar.created_at DESC
    LIMIT 20
  `).all(Number(studentId));

  res.json({ nodeStats, recentAnswers });
});

/**
 * GET /api/teacher/nodes/:nodeId/student-stats
 * 获取某节点下全班学生的答题统计（用于看板节点详情弹窗）
 */
router.get('/nodes/:nodeId/student-stats', (req, res) => {
  const db = getDb();
  const { nodeId } = req.params;
  const { classId } = req.query;
  if (!classId) return res.status(400).json({ error: '缺少 classId 参数' });

  const students = db.prepare(`
    SELECT u.id, u.real_name, u.student_number,
      COALESCE(sns.total_answered, 0) AS total_distinct,
      COALESCE(sns.total_correct, 0) AS total_distinct_correct,
      COALESCE(sns.weighted_rate, 0) AS weighted_rate,
      COALESCE(sns.mastered, 0) AS mastered,
      COALESCE(sns.bkt_p_know, 0) AS bkt_p_know,
      (SELECT COUNT(*) FROM (
        SELECT question_id FROM answer_records
        WHERE user_id = u.id AND node_id = ?
        GROUP BY question_id
        HAVING MIN(created_at) = MIN(created_at)
      ) first_q
      JOIN answer_records ar2 ON ar2.user_id = u.id AND ar2.question_id = first_q.question_id
        AND ar2.created_at = (SELECT MIN(created_at) FROM answer_records WHERE user_id = u.id AND question_id = first_q.question_id)
      WHERE ar2.is_correct = 1
      ) AS first_correct,
      (SELECT COUNT(*) FROM (
        SELECT question_id FROM answer_records
        WHERE user_id = u.id AND node_id = ?
        GROUP BY question_id
        HAVING MIN(is_correct) = 0 AND MAX(is_correct) = 1
      )) AS corrected,
      (SELECT COUNT(*) FROM (
        SELECT question_id FROM answer_records
        WHERE user_id = u.id AND node_id = ?
        GROUP BY question_id
        HAVING MAX(is_correct) = 0
      )) AS all_wrong,
      (SELECT COUNT(*) FROM answer_records WHERE user_id = u.id AND node_id = ?) AS total_attempts
    FROM users u
    LEFT JOIN student_node_stats sns ON sns.node_id = ? AND sns.user_id = u.id
    WHERE u.class_id = ? AND u.role = 'student'
    ORDER BY u.real_name
  `).all(Number(nodeId), Number(nodeId), Number(nodeId), Number(nodeId), Number(nodeId), Number(classId));

  // 补全节点信息
  const node = db.prepare('SELECT knowledge_point, chapter FROM knowledge_nodes WHERE id = ?').get(Number(nodeId));
  if (!node) return res.status(404).json({ error: '节点不存在' });

  res.json({ node, students });
});

// ===== 实时看板 SSE =====

/**
 * 获取看板聚合数据（内部函数，SSE 和 REST 共享）
 */
function getDashboardData(db, classId) {
  archiveExpiredTasks(db);

  // 概览
  const totalStudents = db.prepare(
    `SELECT COUNT(*) AS cnt FROM users WHERE class_id = ? AND role = 'student'`
  ).get(Number(classId)).cnt;

  const stats = db.prepare(`
    SELECT
      COALESCE(SUM(sns.total_answered), 0) AS total_answered,
      COALESCE(AVG(sns.weighted_rate), 0) AS avg_weighted_rate,
      COALESCE(SUM(CASE WHEN sns.mastered = 0 AND sns.total_answered > 0 THEN 1 ELSE 0 END), 0) AS weak_node_count
    FROM student_node_stats sns
    JOIN users u ON sns.user_id = u.id
    WHERE u.class_id = ?
  `).get(Number(classId));

  // 进度面板：每节点覆盖率 + 平均掌握度
  const progressPanel = db.prepare(`
    SELECT n.id AS node_id, n.knowledge_point, n.chapter,
      COUNT(DISTINCT sns.user_id) AS student_count,
      COALESCE(ROUND(AVG(sns.weighted_rate) * 100, 1), 0) AS avg_mastery_pct,
      ROUND(COUNT(DISTINCT sns.user_id) * 100.0 / MAX(?, 1), 1) AS coverage_pct
    FROM knowledge_nodes n
    LEFT JOIN student_node_stats sns ON sns.node_id = n.id
      AND sns.user_id IN (SELECT id FROM users WHERE class_id = ?)
    GROUP BY n.id
    ORDER BY coverage_pct ASC
  `).all(totalStudents, Number(classId));

  // 薄弱学生 Top 5
  const weakStudents = db.prepare(`
    SELECT u.id, u.student_number, u.real_name,
      COALESCE(SUM(sns.total_answered), 0) AS total_answered,
      COALESCE(ROUND(AVG(sns.weighted_rate) * 100, 1), 0) AS avg_mastery_pct
    FROM users u
    LEFT JOIN student_node_stats sns ON sns.user_id = u.id
    WHERE u.class_id = ? AND u.role = 'student'
    GROUP BY u.id
    HAVING total_answered > 0
    ORDER BY avg_mastery_pct ASC
    LIMIT 5
  `).all(Number(classId));

  // 薄弱节点 Top 5
  const weakNodes = db.prepare(`
    SELECT n.id, n.knowledge_point, n.chapter,
      COUNT(sns.user_id) AS student_count,
      COALESCE(ROUND(AVG(sns.weighted_rate) * 100, 1), 0) AS avg_mastery_pct
    FROM knowledge_nodes n
    LEFT JOIN student_node_stats sns ON sns.node_id = n.id
      AND sns.user_id IN (SELECT id FROM users WHERE class_id = ?)
    GROUP BY n.id
    HAVING student_count > 0
    ORDER BY avg_mastery_pct ASC
    LIMIT 5
  `).all(Number(classId));

  // 底部汇总
  const participated = db.prepare(
    `SELECT COUNT(DISTINCT user_id) AS cnt FROM student_node_stats sns
     JOIN users u ON sns.user_id = u.id WHERE u.class_id = ?`
  ).get(Number(classId)).cnt;

  const avgCompletion = db.prepare(`
    SELECT ROUND(AVG(CASE WHEN sns.total_nodes > 0
      THEN sns.mastered * 100.0 / sns.total_nodes ELSE 0 END), 1) AS avg_pct
    FROM (
      SELECT sns2.user_id,
        COUNT(sns2.node_id) AS mastered,
        (SELECT COUNT(*) FROM knowledge_nodes n
         JOIN classes c ON n.map_id = c.map_id WHERE c.id = ?) AS total_nodes
      FROM student_node_stats sns2
      JOIN users u ON sns2.user_id = u.id
      WHERE u.class_id = ? AND sns2.mastered = 1
      GROUP BY sns2.user_id
    ) sns
  `).get(Number(classId), Number(classId));

  const avgMastery = db.prepare(`
    SELECT COALESCE(ROUND(AVG(sns.weighted_rate) * 100, 1), 0) AS avg_pct
    FROM student_node_stats sns
    JOIN users u ON sns.user_id = u.id
    WHERE u.class_id = ?
  `).get(Number(classId));

  return {
    overview: {
      totalStudents,
      totalAnswered: stats.total_answered,
      avgWeightedRate: Math.round((stats.avg_weighted_rate || 0) * 100),
      weakNodeCount: stats.weak_node_count,
    },
    progressPanel,
    weakStudents,
    weakNodes,
    summary: {
      participated,
      totalStudents,
      avgCompletion: avgCompletion?.avg_pct || 0,
      avgMastery: avgMastery?.avg_pct || 0,
    },
  };
}

/**
 * GET /api/teacher/classes/:classId/dashboard/stream
 * SSE 实时看板
 */
router.get('/classes/:classId/dashboard/stream', (req, res) => {
  const { classId } = req.params;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    clearInterval(heartbeat);
  };

  req.on('close', close);
  res.on('close', close);

  // 60 秒无活动则强制关闭
  req.setTimeout(60000);
  req.socket?.setTimeout(60000);

  // 立即发送一次
  const send = () => {
    if (closed) return;
    try {
      const db = getDb();
      const data = getDashboardData(db, Number(classId));
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    } catch (err) {
      res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
    }
  };

  // 心跳 — 每 30 秒发送注释保持连接
  const heartbeat = setInterval(() => {
    if (closed) { clearInterval(heartbeat); return; }
    try { res.write(':heartbeat\n\n'); } catch { close(); }
  }, 30000);

  send();

  // 每 5 秒推送一次
  const timer = setInterval(send, 5000);
});

export default router;
