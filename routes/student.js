/**
 * 学生端路由
 */
import { Router } from 'express';
import { authenticate, requireRole } from '../middlewares/auth.js';
import { getDb, transaction } from '../db/index.js';
import { getNextQuestion, getNodeQuestionStats, getReviewQuestions } from '../services/questionEngine.js';
import { updateAndEvaluate } from '../services/masteryEvaluator.js';
import { generateAIAssistQuestion } from '../services/aiAssist.js';
import { extractOptionsFromStem } from '../utils/options.js';

const router = Router();

// 所有学生路由都需要认证
router.use(authenticate, requireRole('student', 'teacher', 'admin'));

/**
 * GET /api/student/maps
 * 获取学生可访问的知识地图列表
 */
router.get('/maps', (req, res) => {
  const db = getDb();

  let maps;
  if (req.user.role === 'admin') {
    maps = db.prepare('SELECT * FROM knowledge_maps ORDER BY created_at DESC').all();
  } else if (req.user.role === 'teacher') {
    const managedIds = JSON.parse(req.user.managedClassIds || '[]');
    if (managedIds.length === 0) return res.json([]);
    const ph = managedIds.map(() => '?').join(',');
    maps = db.prepare(`
      SELECT DISTINCT km.* FROM knowledge_maps km
      JOIN classes c ON c.map_id = km.id
      WHERE c.id IN (${ph})
      ORDER BY km.created_at DESC
    `).all(...managedIds);
  } else {
    // student：从有效任务获取地图
    const { task } = checkActiveTask(req.user.id, req.user.classId);
    if (task) {
      maps = db.prepare('SELECT * FROM knowledge_maps WHERE id = ?').all(task.map_id);
    } else {
      maps = [];
    }
  }

  res.json(maps);
});

/**
 * GET /api/student/maps/:mapId/starmap
 * 获取知识星空图数据（节点 + 边 + 学生进度）
 */
router.get('/maps/:mapId/starmap', (req, res) => {
  const db = getDb();
  const { mapId } = req.params;
  const userId = req.user.id;

  // 获取所有节点
  const nodes = db.prepare(`
    SELECT n.*,
      (SELECT COUNT(*) FROM question_bank_items WHERE node_id = n.id) AS question_count,
      (SELECT json_object(
        '容易', (SELECT COUNT(*) FROM question_bank_items WHERE node_id = n.id AND difficulty = '容易'),
        '中等', (SELECT COUNT(*) FROM question_bank_items WHERE node_id = n.id AND difficulty = '中等'),
        '困难', (SELECT COUNT(*) FROM question_bank_items WHERE node_id = n.id AND difficulty = '困难')
      )) AS difficulty_dist
    FROM knowledge_nodes n
    WHERE n.map_id = ?
    ORDER BY n.chapter, n.sort_order
  `).all(Number(mapId));

  // 获取所有边
  const edges = db.prepare(`
    SELECT source_id, target_id FROM knowledge_edges WHERE map_id = ?
  `).all(Number(mapId));

  // 获取学生进度
  const progress = db.prepare(`
    SELECT node_id, current_difficulty, weighted_rate, bkt_p_know, mastered,
           total_answered, total_correct
    FROM student_node_stats WHERE user_id = ?
  `).all(userId);

  const progressMap = {};
  for (const p of progress) {
    progressMap[p.node_id] = p;
  }

  // 节点的章节颜色映射
  const chapters = [...new Set(nodes.map(n => n.chapter))];
  const colorPalette = [
    '#4A90D9', '#50C878', '#F5A623', '#E74C3C',
    '#9B59B6', '#1ABC9C', '#E67E22', '#3498DB',
  ];
  const chapterColors = {};
  chapters.forEach((ch, i) => {
    chapterColors[ch] = colorPalette[i % colorPalette.length];
  });

  // 构建返回数据
  const starmapNodes = nodes.map(n => {
    const p = progressMap[n.id] || {};
    return {
      id: n.id,
      chapter: n.chapter,
      knowledgePoint: n.knowledge_point,
      label: n.knowledge_point,
      questionCount: n.question_count,
      difficultyDist: n.difficulty_dist ? JSON.parse(n.difficulty_dist) : {},
      color: chapterColors[n.chapter] || '#888',
      masterStatus: p.mastered ? 'mastered' : (p.total_answered > 0 ? 'learning' : 'new'),
      bktPknow: p.bkt_p_know || 0,
      weightedRate: p.weighted_rate || 0,
      totalAnswered: p.total_answered || 0,
      totalCorrect: p.total_correct || 0,
      radius: 15 + Math.min(Math.sqrt(n.question_count || 1) * 5, 25),
    };
  });

  res.json({
    nodes: starmapNodes,
    edges,
    chapters: chapters.map(ch => ({
      name: ch,
      color: chapterColors[ch],
      nodeCount: nodes.filter(n => n.chapter === ch).length,
    })),
  });
});

/**
 * GET /api/student/nodes/:nodeId/question
 * 获取下一道题
 */
router.get('/nodes/:nodeId/question', (req, res) => {
  const { nodeId } = req.params;
  const userId = req.user.id;
  const difficulty = req.query.difficulty;

  // 任务有效性检查
  const { valid, task } = checkActiveTask(userId, req.user.classId);
  if (!valid) {
    return res.status(403).json({ error: '当前无有效测验任务' });
  }
  if (new Date() > new Date(task.deadline)) {
    return res.status(403).json({ error: '测验已结束' });
  }

  const opts = {};
  if (difficulty === '简单' || difficulty === '中等' || difficulty === '困难') {
    opts.difficultyMode = difficulty;
  }

  const result = getNextQuestion(userId, Number(nodeId), opts);

  if (!result.question) {
    const stats = getNodeQuestionStats(userId, Number(nodeId));
    return res.json({
      hasQuestion: false,
      question: null,
      poolStats: stats,
      queueEmpty: result.queueEmpty || false,
      allExhausted: result.allExhausted || false,
      message: '该知识点暂无题目',
    });
  }

  res.json({
    hasQuestion: true,
    question: result.question,
    poolStats: {
      teacherCount: result.pool.teacher,
      aiCount: result.pool.ai,
    },
    queueEmpty: result.queueEmpty || false,
    allExhausted: result.allExhausted || false,
    queueTotal: result.queueTotal,
    queueRemaining: result.queueRemaining,
  });
});

/**
 * POST /api/student/answer
 * 提交答题
 */
router.post('/answer', (req, res) => {
  const { nodeId, questionId, questionType, difficulty, sourceTag, studentAnswer, answerTimeMs } = req.body;
  const userId = req.user.id;
  const classId = req.user.classId;

  // 任务有效性检查
  const { valid, task } = checkActiveTask(userId, req.user.classId);
  if (!valid) {
    return res.status(403).json({ error: '当前无有效测验任务' });
  }
  if (new Date() > new Date(task.deadline)) {
    return res.status(403).json({ error: '测验已结束' });
  }

  if (!nodeId || !questionId || !studentAnswer) {
    return res.status(400).json({ error: '缺少必填参数' });
  }

  const db = getDb();

  // 获取正确答案
  let correctAnswer = null;
  let questionDetails = null;
  if (sourceTag === '【教师上传】') {
    const q = db.prepare('SELECT answer, analysis, explanation, extension FROM question_bank_items WHERE id = ?').get(questionId);
    if (q) { correctAnswer = q.answer; questionDetails = q; }
  } else {
    const q = db.prepare('SELECT answer, analysis, explanation, extension FROM student_ai_questions WHERE id = ?').get(questionId);
    if (q) { correctAnswer = q.answer; questionDetails = q; }
  }

  if (!correctAnswer) {
    return res.status(404).json({ error: '题目不存在' });
  }

  // 判断是否正确
  const isCorrect = normalizeAnswer(studentAnswer) === normalizeAnswer(correctAnswer);

  // 写入答题记录
  const result = transaction((txDb) => {
    txDb.prepare(`
      INSERT INTO answer_records
        (user_id, class_id, node_id, question_id, source_tag, q_type, difficulty,
         student_answer, is_correct, answer_time_ms, session_id, task_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      userId, classId, Number(nodeId), questionId, sourceTag, questionType,
      difficulty, studentAnswer, isCorrect ? 1 : 0,
      answerTimeMs || null, null, task.id,
    );

    // 更新节点状态 + 评估掌握度
    const evalResult = updateAndEvaluate(txDb, userId, Number(nodeId), {
      difficulty,
      isCorrect,
    });

    return evalResult;
  });

  // 返回结果
  res.json({
    isCorrect,
    correctAnswer,
    showCorrectAnswer: true,
    questionDetails: questionDetails ? {
      analysis: questionDetails.analysis || '',
      explanation: questionDetails.explanation || '',
      extension: questionDetails.extension || '',
    } : null,
    mastery: {
      mastered: result.mastered,
      weightedRate: result.weightedRate,
      currentDifficulty: ['容易', '中等', '困难'][result.currentDifficulty - 1],
      totalAnswered: result.totalAnswered,
      totalCorrect: result.totalCorrect,
      pKnow: result.pKnow,
    },
    // 如果掌握，显示 AI 帮加练入口
    aiAssistAvailable: result.mastered,
  });
});

/**
 * POST /api/student/ai-assist
 * AI 帮加练
 */

/**
 * POST /api/student/nodes/:nodeId/set-difficulty
 * 设置节点出题难度，重置队列
 */
router.post('/nodes/:nodeId/set-difficulty', (req, res) => {
  const { nodeId } = req.params;
  const { difficulty } = req.body;
  const userId = req.user.id;

  if (!['简单', '中等', '困难', null].includes(difficulty)) {
    return res.status(400).json({ error: '无效的难度值' });
  }

  const db = getDb();
  const queue = resetQuestionQueue(db, userId, Number(nodeId), difficulty);

  res.json({
    success: true,
    difficulty,
    queueSize: queue.length,
  });
});
router.post('/ai-assist', async (req, res) => {
  const { nodeId } = req.body;
  const userId = req.user.id;

  if (!nodeId) {
    return res.status(400).json({ error: '缺少节点 ID' });
  }

  const db = getDb();

  // 获取最近答题记录（用于 prompt）
  const recentAnswers = db.prepare(`
    SELECT ar.*, 
      CASE WHEN ar.source_tag = '【教师上传】' THEN q.stem ELSE saq.stem END AS stem
    FROM answer_records ar
    LEFT JOIN question_bank_items q ON ar.source_tag = '【教师上传】' AND ar.question_id = q.id
    LEFT JOIN student_ai_questions saq ON ar.source_tag = '【AI生成】' AND ar.question_id = saq.id
    WHERE ar.user_id = ? AND ar.node_id = ?
    ORDER BY ar.created_at DESC
    LIMIT 5
  `).all(userId, Number(nodeId));

  // AI 帮加练
  const result = await generateAIAssistQuestion(userId, Number(nodeId), {
    subject: '', // 将在地图中获取
    recentAnswers: recentAnswers.map(a => ({
      stem: a.stem || '',
      difficulty: a.difficulty,
      isCorrect: a.is_correct === 1,
    })),
  });

  if (!result.success) {
    return res.status(500).json({ error: result.error });
  }

  res.json({
    success: true,
    question: result.question,
  });
});

/**
 * GET /api/student/nodes/:nodeId/review
 * 获取已答题目的回顾（题干、答案、解析、延伸）
 */
router.get('/nodes/:nodeId/review', (req, res) => {
  const { nodeId } = req.params;
  const userId = req.user.id;
  const questions = getReviewQuestions(userId, Number(nodeId));
  res.json({ questions });
});

/**
 * GET /api/student/nodes/:nodeId/stats
 * 获取节点学习统计
 */
router.get('/nodes/:nodeId/stats', (req, res) => {
  const { nodeId } = req.params;
  const userId = req.user.id;
  const db = getDb();

  const stats = db.prepare(
    `SELECT * FROM student_node_stats WHERE user_id = ? AND node_id = ?`
  ).get(userId, Number(nodeId));

  const poolStats = getNodeQuestionStats(userId, Number(nodeId));

  res.json({
    ...poolStats,
    currentDifficulty: stats?.current_difficulty
      ? ['容易', '中等', '困难'][stats.current_difficulty - 1]
      : '中等',
      bktPknow: stats?.bkt_p_know || 0,
    weightedRate: stats?.weighted_rate || 0,
    mastered: stats?.mastered === 1,
    totalAnswered: stats?.total_answered || 0,
    totalCorrect: stats?.total_correct || 0,
  });
});

/**
 * GET /api/student/evaluation
 * 学生综合评价
 */
router.get('/evaluation', (req, res) => {
  const userId = req.user.id;
  const db = getDb();

  // 获取该生的汇总评价
  let evalData = db.prepare(
    `SELECT * FROM student_evaluations WHERE user_id = ?`
  ).all(userId);

  // 如果还没有评价数据，实时计算
  if (evalData.length === 0) {
    // 按地图分组统计
    const mapStats = db.prepare(`
      SELECT
        n.map_id,
        COUNT(*) AS total_answered,
        SUM(ar.is_correct) AS total_correct,
        ROUND(AVG(ar.is_correct), 2) AS accuracy
      FROM answer_records ar
      JOIN knowledge_nodes n ON ar.node_id = n.id
      WHERE ar.user_id = ?
      GROUP BY n.map_id
    `).all(userId);

    evalData = mapStats;
  }

  // 获取各个节点的掌握情况
  const nodeStats = db.prepare(`
    SELECT n.knowledge_point, n.chapter, sns.mastered, sns.weighted_rate,
           sns.total_answered, sns.total_correct
    FROM student_node_stats sns
    JOIN knowledge_nodes n ON sns.node_id = n.id
    WHERE sns.user_id = ?
    ORDER BY sns.weighted_rate ASC
  `).all(userId);

  const weakNodes = nodeStats
    .filter(n => !n.mastered && n.total_answered > 0)
    .slice(0, 5);
  const strongNodes = nodeStats
    .filter(n => n.mastered)
    .slice(0, 5);

  res.json({
    maps: evalData,
    weakNodes: weakNodes.map(n => ({
      chapter: n.chapter,
      point: n.knowledge_point,
      weightedRate: n.weighted_rate,
      totalAnswered: n.total_answered,
    })),
    strongNodes: strongNodes.map(n => ({
      chapter: n.chapter,
      point: n.knowledge_point,
      weightedRate: n.weighted_rate,
    })),
    nodeStats,
  });
});

/**
 * 检查学生是否有有效任务（惰性归档过期任务）
 * 返回 { valid: boolean, task: object|null }
 */
function checkActiveTask(userId, classId) {
  const db = getDb();

  // 惰性归档（兼容前端传的 deadline 含 T 格式）
  db.prepare(`
    UPDATE tasks SET status = 'archived'
    WHERE status = 'active' AND replace(deadline, 'T', ' ') < datetime('now', 'localtime')
  `).run();

  const task = db.prepare(`
    SELECT t.id, t.map_id, t.title, t.deadline, t.status
    FROM tasks t
    JOIN knowledge_maps km ON t.map_id = km.id
    WHERE t.class_id = ? AND t.status = 'active'
    LIMIT 1
  `).get(Number(classId));

  if (!task) return { valid: false, task: null };
  return { valid: true, task };
}

/**
 * GET /api/student/task/status
 * 获取学生当前有效任务状态
 */
router.get('/task/status', (req, res) => {
  const db = getDb();
  const userId = req.user.id;
  const classId = req.user.classId;

  if (!classId) return res.json({ hasActiveTask: false, message: '未分配班级' });

  // 惰性归档（兼容前端传的 deadline 含 T 格式）
  db.prepare(`
    UPDATE tasks SET status = 'archived'
    WHERE status = 'active' AND replace(deadline, 'T', ' ') < datetime('now', 'localtime')
  `).run();

  const task = db.prepare(`
    SELECT t.id, t.map_id, t.title, t.deadline, t.status,
      km.name AS map_name
    FROM tasks t
    JOIN knowledge_maps km ON t.map_id = km.id
    WHERE t.class_id = ? AND t.status = 'active'
    LIMIT 1
  `).get(Number(classId));

  if (!task) {
    return res.json({ hasActiveTask: false, message: '当前无测验任务' });
  }

  const now = new Date();
  const deadline = new Date(task.deadline);
  const expired = now > deadline;

  res.json({
    hasActiveTask: true,
    taskId: task.id,
    mapId: task.map_id,
    title: task.title || task.map_name,
    deadline: task.deadline,
    expired,
    mapName: task.map_name,
  });
});

/**
 * 标准化答案对比
 */
function normalizeAnswer(answer) {
  if (!answer) return '';
  const a = answer.trim().toUpperCase();
  if (/^(对|正确|√|T)$/i.test(a)) return '正确';
  if (/^(错|错误|×|F)$/i.test(a)) return '错误';
  return a.replace(/[^A-D]/g, '').split('').sort().join('');
}

export default router;
