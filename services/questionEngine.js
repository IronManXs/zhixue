/**
 * 出题引擎 — 基于有序队列 + 去重 + 分层策略
 *
 * 队列构建规则：
 *   1. 排除已全部回答正确的题目
 *   2. 优先级：未答题 → 答错题
 *   3. 按难度加权分配比例
 *   4. 全部答对耗尽时标记 allExhausted
 */
import { getDb } from '../db/index.js';
import { extractOptionsFromStem } from '../utils/options.js';
import { LEVEL_DIFFICULTY } from '../utils/validators.js';

const QUEUE_MAX = 12;
const QUEUE_MIN = 8;

/**
 * 打乱数组（Fisher-Yates）
 */
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * 构建出题队列 — 去重 + 分层 + 耗尽检测
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} userId
 * @param {number} nodeId
 * @param {string|null} difficulty - '简单'/'中等'/'困难'/null
 * @returns {{ queue: number[], allExhausted: boolean }}
 */
export function buildQuestionQueue(db, userId, nodeId, difficulty) {
  const all = db.prepare(
    'SELECT id, difficulty FROM question_bank_items WHERE node_id = ?'
  ).all(nodeId);

  if (all.length === 0) return { queue: [], allExhausted: false };

  // 查询该用户的答题情况
  const answeredRows = db.prepare(
    'SELECT DISTINCT question_id, is_correct FROM answer_records WHERE user_id = ? AND node_id = ?'
  ).all(userId, nodeId);
  const answeredIds = new Set();
  const wrongIds = new Set();
  for (const r of answeredRows) {
    answeredIds.add(r.question_id);
    if (r.is_correct === 0) wrongIds.add(r.question_id);
  }

  // 全部答对耗尽检测
  const allCovered = all.every(q => answeredIds.has(q.id));
  const anyWrong = all.some(q => wrongIds.has(q.id));
  if (allCovered && !anyWrong) {
    return { queue: [], allExhausted: true };
  }

  // 构建可用池：未答题优先，其次答错题
  const pool = all.filter(q => !answeredIds.has(q.id) || wrongIds.has(q.id));

  if (pool.length === 0) return { queue: [], allExhausted: false };

  // 按难度分组
  const groups = { 容易: [], 中等: [], 困难: [] };
  for (const q of pool) {
    if (groups[q.difficulty]) groups[q.difficulty].push(q.id);
  }

  // 未选择难度 → 全量打乱（未答在前，答错在后）
  if (!difficulty) {
    const unaskedIds = pool.filter(q => !answeredIds.has(q.id)).map(q => q.id);
    const wrongIdsOnly = pool.filter(q => answeredIds.has(q.id) && wrongIds.has(q.id)).map(q => q.id);
    return { queue: [...shuffle(unaskedIds), ...shuffle(wrongIdsOnly)], allExhausted: false };
  }

  const N = Math.min(pool.length, Math.max(QUEUE_MIN, Math.floor(Math.random() * (QUEUE_MAX - QUEUE_MIN + 1) + QUEUE_MIN)));

  let queue = [];

  if (difficulty === '简单') {
    const easy = groups['容易'];
    const med = groups['中等'];
    if (easy.length === 0) return { queue: [], allExhausted: false };
    let W = med.length > 0 ? Math.min(med.length, Math.max(1, Math.round(N * 0.1))) : 0;
    let M = N - W;
    if (M > easy.length) { W = Math.min(med.length, N - easy.length); M = easy.length; }
    queue = [...shuffle(easy).slice(0, M), ...shuffle(med).slice(0, W)];
  } else if (difficulty === '中等') {
    const med = groups['中等'];
    const hard = groups['困难'];
    if (med.length === 0) return { queue: [], allExhausted: false };
    let W = hard.length > 0 ? Math.min(hard.length, Math.max(1, Math.round(N * 0.1))) : 0;
    let M = N - W;
    if (M > med.length) { W = Math.min(hard.length, N - med.length); M = med.length; }
    queue = [...shuffle(med).slice(0, M), ...shuffle(hard).slice(0, W)];
  } else if (difficulty === '困难') {
    const hard = groups['困难'];
    if (hard.length === 0) return { queue: [], allExhausted: false };
    queue = shuffle(hard).slice(0, N);
  }

  return { queue, allExhausted: false };
}

/**
 * 重置队列（切换难度时调用）
 */
export function resetQuestionQueue(db, userId, nodeId, difficulty) {
  const { queue, allExhausted } = buildQuestionQueue(db, userId, nodeId, difficulty);
  db.prepare(`
    UPDATE student_node_stats SET question_queue = ?, queue_index = 0, difficulty_mode = ?
    WHERE user_id = ? AND node_id = ?
  `).run(JSON.stringify(queue), difficulty || null, userId, nodeId);
  return { queue, allExhausted };
}

/**
 * 确保队列有效，返回当前队列和 index（以及耗尽标记）
 */
function ensureQueue(db, userId, nodeId) {
  const stats = db.prepare(
    'SELECT question_queue, queue_index, difficulty_mode FROM student_node_stats WHERE user_id = ? AND node_id = ?'
  ).get(userId, nodeId);

  if (!stats) return { queue: [], index: 0, allExhausted: false };

  let queue = [];
  try { queue = JSON.parse(stats.question_queue || '[]'); } catch { queue = []; }
  let index = stats.queue_index || 0;

  // 队列耗尽时自动重建（带去重）
  if (index >= queue.length || queue.length === 0) {
    const { queue: newQueue, allExhausted } = buildQuestionQueue(db, userId, nodeId, stats.difficulty_mode);
    queue = newQueue;
    index = 0;
    db.prepare('UPDATE student_node_stats SET question_queue = ?, queue_index = 0 WHERE user_id = ? AND node_id = ?')
      .run(JSON.stringify(queue), userId, nodeId);
    return { queue, index, allExhausted };
  }

  return { queue, index, allExhausted: false };
}

/**
 * 从队列取下一题
 */
export function getNextQuestion(userId, nodeId, opts = {}) {
  const db = getDb();

  // 确保 stats 记录存在
  let stats = db.prepare('SELECT id FROM student_node_stats WHERE user_id = ? AND node_id = ?').get(userId, nodeId);
  if (!stats) {
    db.prepare("INSERT INTO student_node_stats (user_id, node_id, question_queue, queue_index) VALUES (?, ?, '[]', 0)").run(userId, nodeId);
  }

  // 如果前端传了 difficultyMode，先切换
  if (opts.difficultyMode !== undefined) {
    const curDiff = db.prepare('SELECT difficulty_mode FROM student_node_stats WHERE user_id = ? AND node_id = ?').get(userId, nodeId);
    const cur = curDiff?.difficulty_mode || null;
    if (cur !== opts.difficultyMode) {
      const { allExhausted } = resetQuestionQueue(db, userId, nodeId, opts.difficultyMode);
      if (allExhausted) {
        return { question: null, pool: { teacher: 0, ai: 0 }, queueEmpty: true, allExhausted: true };
      }
    }
  }

  const { queue, index, allExhausted } = ensureQueue(db, userId, nodeId);

  if (allExhausted) {
    return { question: null, pool: { teacher: 0, ai: 0 }, queueEmpty: true, allExhausted: true };
  }

  if (queue.length === 0 || index >= queue.length) {
    return { question: null, pool: { teacher: 0, ai: 0 }, queueEmpty: true, allExhausted: false };
  }

  const qId = queue[index];

  // 取题
  let question = db.prepare(
    'SELECT q.*, n.chapter, n.knowledge_point FROM question_bank_items q' +
    ' JOIN knowledge_nodes n ON q.node_id = n.id WHERE q.id = ?'
  ).get(qId);

  // 如果教师题被删了，尝试 AI 题
  if (!question) {
    const aiQ = db.prepare(
      'SELECT saq.*, n.chapter, n.knowledge_point FROM student_ai_questions saq' +
      ' JOIN knowledge_nodes n ON saq.node_id = n.id' +
      ' WHERE saq.user_id = ? AND saq.node_id = ? ORDER BY saq.created_at DESC LIMIT 1'
    ).get(userId, nodeId);
    if (aiQ) {
      db.prepare('UPDATE student_node_stats SET queue_index = queue_index + 1 WHERE user_id = ? AND node_id = ?')
        .run(userId, nodeId);
      return { question: formatQuestion(aiQ), pool: { teacher: 0, ai: 1 }, queueEmpty: false, allExhausted: false };
    }
    // 题不存在，跳过
    db.prepare('UPDATE student_node_stats SET queue_index = queue_index + 1 WHERE user_id = ? AND node_id = ?')
      .run(userId, nodeId);
    return getNextQuestion(userId, nodeId, opts);
  }

  // 推进队列 index
  db.prepare('UPDATE student_node_stats SET queue_index = queue_index + 1 WHERE user_id = ? AND node_id = ?')
    .run(userId, nodeId);

  return {
    question: formatQuestion(question),
    pool: { teacher: 1, ai: 0 },
    queueEmpty: index + 1 >= queue.length,
    queueTotal: queue.length,
    queueRemaining: queue.length - index - 1,
    allExhausted: false,
  };
}

function formatQuestion(q) {
  let options = [];
  try {
    options = typeof q.options_json === 'string'
      ? JSON.parse(q.options_json)
      : q.options_json || [];
  } catch { options = []; }
  if (!options || options.length === 0) {
    if (q.q_type === 'judge') {
      options = [{ label: 'A', text: '正确' }, { label: 'B', text: '错误' }];
    } else {
      options = extractOptionsFromStem(q.stem);
    }
  }
  return {
    id: q.id, nodeId: q.node_id, type: q.q_type, difficulty: q.difficulty,
    stem: q.stem, options, chapter: q.chapter, knowledgePoint: q.knowledge_point,
    sourceTag: q.source_tag,
  };
}

export function getNodeQuestionStats(userId, nodeId) {
  const db = getDb();
  const teacherCount = db.prepare('SELECT COUNT(*) AS cnt FROM question_bank_items WHERE node_id = ?').get(nodeId).cnt;
  const aiCount = db.prepare('SELECT COUNT(*) AS cnt FROM student_ai_questions WHERE user_id = ? AND node_id = ?').get(userId, nodeId).cnt;
  const answeredCount = db.prepare('SELECT COUNT(*) AS cnt FROM answer_records WHERE user_id = ? AND node_id = ?').get(userId, nodeId).cnt;
  return { teacherCount, aiCount, answeredCount };
}

export default { getNextQuestion, getNodeQuestionStats };
