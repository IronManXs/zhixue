/**
 * 出题引擎 — 基于有序队列 + 分层 + 耗尽检测
 *
 * 队列构建规则：
 *   1. 未选择难度：容易 → 中等 → 困难 优先顺序
 *   2. 已答题节点：答错题（优先）→ 未答题 → 答对题不出现在队列
 *   3. 全部答对耗尽时标记 allExhausted → 提示 AI 加练
 *   4. 题库题数不足时不硬凑队列，AI 加练兜底
 */
import { getDb } from '../db/index.js';
import { extractOptionsFromStem } from '../utils/options.js';
import { LEVEL_DIFFICULTY } from '../utils/validators.js';

const QUEUE_MAX = 12;
const QUEUE_MIN = 8;

const DIFF_ORDER = ['容易', '中等', '困难'];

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
 * 构建出题队列 — 分层 + 按难度排序 + 耗尽检测
 */
export function buildQuestionQueue(db, userId, nodeId, difficulty) {
  const all = db.prepare(
    'SELECT id, difficulty FROM question_bank_items WHERE node_id = ?'
  ).all(nodeId);

  if (all.length === 0) return { queue: [], allExhausted: false };

  // 查询答题情况
  const answeredRows = db.prepare(
    'SELECT DISTINCT question_id, is_correct FROM answer_records WHERE user_id = ? AND node_id = ?'
  ).all(userId, nodeId);
  const answeredIds = new Set();
  const wrongIds = new Set();
  for (const r of answeredRows) {
    answeredIds.add(r.question_id);
    if (r.is_correct === 0) wrongIds.add(r.question_id);
  }

  // 检测：是否所有题都已正确回答（首次答对且从未答错）
  const allNeverWrong = all.every(q => answeredIds.has(q.id) && !wrongIds.has(q.id));
  if (allNeverWrong) {
    return { queue: [], allExhausted: true };
  }

  // 检测是否无题可抽
  const hasUnanswered = all.some(q => !answeredIds.has(q.id));
  const hasWrong = all.some(q => wrongIds.has(q.id));
  if (!hasUnanswered && !hasWrong) {
    return { queue: [], allExhausted: true };
  }

  // 分层：答错题（优先）→ 未答题 → 答对题排除
  const wrongPool = all.filter(q => wrongIds.has(q.id));
  const unaskedPool = all.filter(q => !answeredIds.has(q.id));

  // 按难度排序辅助函数
  function sortByDifficulty(arr) {
    return [...arr].sort((a, b) => DIFF_ORDER.indexOf(a.difficulty) - DIFF_ORDER.indexOf(b.difficulty));
  }

  // 选择难度 → 限定难度范围
  if (difficulty) {
    let pool;
    if (difficulty === '简单') {
      const easyWrong = wrongPool.filter(q => q.difficulty === '容易');
      const easyUnasked = unaskedPool.filter(q => q.difficulty === '容易');
      const medWrong = wrongPool.filter(q => q.difficulty === '中等');
      const medUnasked = unaskedPool.filter(q => q.difficulty === '中等');
      pool = [...easyWrong, ...easyUnasked, ...medWrong, ...medUnasked];
      if (pool.length === 0) return { queue: [], allExhausted: false };
      const N = Math.min(pool.length, Math.max(QUEUE_MIN, Math.floor(Math.random() * (QUEUE_MAX - QUEUE_MIN + 1) + QUEUE_MIN)));
      return { queue: pool.slice(0, N).map(q => q.id), allExhausted: false };
    }
    if (difficulty === '中等') {
      const medWrong = wrongPool.filter(q => q.difficulty === '中等');
      const medUnasked = unaskedPool.filter(q => q.difficulty === '中等');
      const hardWrong = wrongPool.filter(q => q.difficulty === '困难');
      const hardUnasked = unaskedPool.filter(q => q.difficulty === '困难');
      pool = [...medWrong, ...medUnasked, ...hardWrong, ...hardUnasked];
      if (pool.length === 0) return { queue: [], allExhausted: false };
      const N = Math.min(pool.length, Math.max(QUEUE_MIN, Math.floor(Math.random() * (QUEUE_MAX - QUEUE_MIN + 1) + QUEUE_MIN)));
      return { queue: pool.slice(0, N).map(q => q.id), allExhausted: false };
    }
    if (difficulty === '困难') {
      pool = [...wrongPool.filter(q => q.difficulty === '困难'), ...unaskedPool.filter(q => q.difficulty === '困难')];
      if (pool.length === 0) return { queue: [], allExhausted: false };
      const N = Math.min(pool.length, Math.max(QUEUE_MIN, Math.floor(Math.random() * (QUEUE_MAX - QUEUE_MIN + 1) + QUEUE_MIN)));
      return { queue: pool.slice(0, N).map(q => q.id), allExhausted: false };
    }
  }

  // 未选择难度：按 容易→中等→困难 排序，答错在前、未答在后
  const wrongSorted = sortByDifficulty(wrongPool);
  const unaskedSorted = sortByDifficulty(unaskedPool);
  const ordered = [...wrongSorted, ...unaskedSorted];

  return { queue: ordered.map(q => q.id), allExhausted: false };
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
 * 确保队列有效
 */
function ensureQueue(db, userId, nodeId) {
  const stats = db.prepare(
    'SELECT question_queue, queue_index, difficulty_mode FROM student_node_stats WHERE user_id = ? AND node_id = ?'
  ).get(userId, nodeId);

  if (!stats) return { queue: [], index: 0, allExhausted: false };

  let queue = [];
  try { queue = JSON.parse(stats.question_queue || '[]'); } catch { queue = []; }
  let index = stats.queue_index || 0;

  // 队列耗尽时重建（携带最新答题数据去重）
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

/**
 * 获取节点答题回顾
 */
export function getReviewQuestions(userId, nodeId) {
  const db = getDb();
  const records = db.prepare(`
    SELECT DISTINCT ar.question_id, q.stem, q.answer, q.explanation, q.extension,
      q.q_type, q.difficulty, q.options_json
    FROM answer_records ar
    JOIN question_bank_items q ON q.id = ar.question_id
    WHERE ar.user_id = ? AND ar.node_id = ?
    ORDER BY ar.id ASC
  `).all(userId, nodeId);
  return records.map(r => ({
    id: r.question_id,
    stem: r.stem,
    answer: r.answer,
    explanation: r.explanation || '',
    extension: r.extension || '',
    type: r.q_type,
    difficulty: r.difficulty,
    options: parseOptions(r),
  }));
}

function parseOptions(q) {
  try { return JSON.parse(q.options_json || '[]'); } catch { return []; }
}

export default { getNextQuestion, getNodeQuestionStats, getReviewQuestions };
