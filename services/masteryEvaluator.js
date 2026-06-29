/**
 * 掌握度评估器
 *
 * 双机制评估：
 *   ≤ 4 题 → 加权滑动窗口 + 拉普拉斯平滑 + 连续正确（启发式）
 *   ≥ 5 题 → 贝叶斯知识追踪（BKT）
 *
 * BKT 四参数：
 *   p(L₀) = 0.30  初始掌握概率
 *   p(T)  = 0.15  学习率（答一题后从不掌握→掌握的转移概率）
 *   p(S)  = 0.10  失误率（掌握了但答错）
 *   p(G)  = 0.25  猜对率（没掌握但答对，4 选 1 约 25%）
 *   掌握阈值 p(L) ≥ 0.85
 */
import { DIFFICULTY_LEVEL } from '../utils/validators.js';

// 难度权重映射（启发式用）
const DIFFICULTY_WEIGHTS = { 容易: 1.0, 中等: 1.5, 困难: 2.0 };

// BKT 参数
const BKT = {
  P_KNOWN_INIT: 0.30,
  P_TRANSIT: 0.15,
  P_SLIP: 0.10,
  P_GUESS: 0.25,
  MASTERY_THRESHOLD: 0.85,
  BKT_MIN_ANSWERS: 5,
};

// 启发式配置
const HEURISTIC = {
  WINDOW_SIZE: 8,
  MIN_QUESTIONS: 6,
  CONSECUTIVE_CORRECT: 3,
  MASTERY_THRESHOLD: 0.75,
};

/**
 * BKT 单步更新 — 根据一道题的答题结果更新掌握概率
 *
 * @param {number} pKnow   当前掌握概率 (0~1)
 * @param {boolean} isCorrect  本题是否答对
 * @returns {number} 更新后的掌握概率
 */
export function bktUpdate(pKnow, isCorrect, evidenceWeight = 1.0) {
  // 答对时：P(正确|掌握) vs P(正确|没掌握)
  const pCorrect = pKnow * (1 - BKT.P_SLIP) + (1 - pKnow) * BKT.P_GUESS;
  // 后验概率
  let pPosterior;
  if (isCorrect) {
    pPosterior = (pKnow * (1 - BKT.P_SLIP)) / pCorrect;
  } else {
    pPosterior = (pKnow * BKT.P_SLIP) / (1 - pCorrect);
  }
  // 学习转移
  const updated = pPosterior + (1 - pPosterior) * BKT.P_TRANSIT;
  // evidenceWeight < 1 时按比例衰减更新幅度（重复题递减计入）
  return pKnow + (updated - pKnow) * evidenceWeight;
}

/**
 * BKT 批量评估 — 对一组答题序列计算最终掌握概率
 *
 * @param {Array<{isCorrect: boolean}>} answers  答题序列（按时间顺序）
 * @param {number} [pInit]  初始掌握概率，默认 BKT.P_KNOWN_INIT
 * @returns {{ mastered: boolean, pKnow: number }}
 */
export function evaluateBKT(answers, pInit) {
  let pKnow = pInit !== undefined ? pInit : BKT.P_KNOWN_INIT;
  for (const a of answers) {
    pKnow = bktUpdate(pKnow, a.isCorrect, a.evidenceWeight ?? 1.0);
  }
  return {
    mastered: pKnow >= BKT.MASTERY_THRESHOLD,
    pKnow: Math.round(pKnow * 100) / 100,
  };
}

/**
 * 评估节点掌握度 — 双机制自动切换
 *
 * @param {Array<{difficulty: string, isCorrect: number|boolean}>} answers
 * @param {number} [pKnowInit]  当前 BKT pKnow 值（仅 ≥5 题时使用）
 * @returns {{
 *   mastered: boolean,
 *   weightedRate: number,
 *   pKnow: number|null,
 *   totalAnswered: number,
 *   consecutiveCorrect: number,
 *   reason: string,
 *   mechanism: string,  // 'heuristic' | 'bkt'
 * }}
 */
export function evaluateMastery(answers, pKnowInit, totalDistinct, totalCorrect, totalNodeQuestions) {
  const totalAnswered = answers.length;
  if (totalDistinct === undefined) totalDistinct = totalAnswered;
  if (totalCorrect === undefined) totalCorrect = totalDistinct;
  if (totalNodeQuestions === undefined) totalNodeQuestions = totalDistinct;

  // 节点总题数 < 5 且学生全部答完且全部答对 → 已掌握
  if (totalNodeQuestions > 0 && totalNodeQuestions < 5 && totalDistinct === totalNodeQuestions && totalCorrect === totalNodeQuestions) {
    return {
      mastered: true,
      weightedRate: 1,
      pKnow: 1,
      totalAnswered,
      consecutiveCorrect: answers.length,
      reason: 'mastered_all_correct',
      mechanism: 'all_correct',
    };
  }

  if (totalAnswered >= BKT.BKT_MIN_ANSWERS) {
    const bktResult = evaluateBKT(answers, pKnowInit);
    return {
      mastered: bktResult.mastered,
      weightedRate: bktResult.pKnow,
      pKnow: bktResult.pKnow,
      totalAnswered,
      consecutiveCorrect: countConsecutiveCorrect(answers),
      reason: bktResult.mastered ? 'mastered' : 'bkt_not_mastered',
      mechanism: 'bkt',
    };
  }

  // ── 启发式路径（< 5 题）──
  const window = answers.slice(-HEURISTIC.WINDOW_SIZE);
  const totalInWindow = window.length;
  const consecCorrect = countConsecutiveCorrect(window);

  if (totalDistinct < HEURISTIC.MIN_QUESTIONS && totalInWindow < HEURISTIC.MIN_QUESTIONS) {
    return {
      mastered: false,
      weightedRate: 0,
      pKnow: null,
      totalAnswered,
      consecutiveCorrect: consecCorrect,
      reason: 'insufficient_data',
      mechanism: 'heuristic',
    };
  }

  let totalWeight = 0;
  let totalScore = 0;
  for (const a of window) {
    const w = DIFFICULTY_WEIGHTS[a.difficulty] || 1.0;
    totalWeight += w;
    totalScore += a.isCorrect ? w : -w;
  }

  const priorWeight = totalWeight * 0.5;
  const weightedRate = Math.max(0, Math.min(1, (totalScore + priorWeight) / (totalWeight + priorWeight)));
  const mastered =
    weightedRate >= HEURISTIC.MASTERY_THRESHOLD &&
    totalInWindow >= HEURISTIC.MIN_QUESTIONS &&
    consecCorrect >= HEURISTIC.CONSECUTIVE_CORRECT;

  return {
    mastered,
    weightedRate: Math.round(weightedRate * 100) / 100,
    pKnow: null,
    totalAnswered,
    consecutiveCorrect: consecCorrect,
    reason: mastered
      ? 'mastered'
      : weightedRate < HEURISTIC.MASTERY_THRESHOLD
        ? 'low_weighted_rate'
        : consecCorrect < HEURISTIC.CONSECUTIVE_CORRECT
          ? 'recent_wrong'
          : 'insufficient_data',
    mechanism: 'heuristic',
  };
}

/**
 * 计算最近连续正确数
 */
function countConsecutiveCorrect(answers) {
  let count = 0;
  for (let i = answers.length - 1; i >= 0; i--) {
    if (answers[i].isCorrect) count++;
    else break;
  }
  return count;
}

/**
 * 更新学生节点状态并返回最新掌握度
 */
export function updateAndEvaluate(db, userId, nodeId, latestAnswer) {
  // 获取或创建节点状态
  let stats = db.prepare(
    `SELECT * FROM student_node_stats WHERE user_id = ? AND node_id = ?`
  ).get(userId, nodeId);

  if (!stats) {
    db.prepare(`
      INSERT INTO student_node_stats (user_id, node_id, current_difficulty, answer_window, bkt_p_know, question_queue, queue_index)
      VALUES (?, ?, 2, '[]', 0.30, '[]', 0)
    `).run(userId, nodeId);
    stats = db.prepare(
      `SELECT * FROM student_node_stats WHERE user_id = ? AND node_id = ?`
    ).get(userId, nodeId);
  }

  // 追加答题到窗口（启发式用）
  const window = JSON.parse(stats.answer_window || '[]');
  window.push({
    difficulty: latestAnswer.difficulty,
    isCorrect: latestAnswer.isCorrect ? 1 : 0,
  });
  while (window.length > HEURISTIC.WINDOW_SIZE) window.shift();

  // 收集全部答题序列（按 question_id 分组，重复题递减证据权重）
  const allRows = db.prepare(
    `SELECT question_id, is_correct FROM answer_records WHERE user_id = ? AND node_id = ? ORDER BY id ASC`
  ).all(userId, nodeId);
  const seen = new Map();
  const weightedAnswers = allRows.map(r => {
    const count = seen.get(r.question_id) || 0;
    seen.set(r.question_id, count + 1);
    return {
      isCorrect: r.is_correct === 1,
      evidenceWeight: Math.pow(0.5, count),  // 首次1.0, 第2次0.5, 第3次0.25...
    };
  });

  // 如果当前答题还没写入 answer_records（事务内先 INSERT 再调此函数）
  // 所以 allRows 已包含当前记录

  // 双机制评估
  const totalDistinct = db.prepare("SELECT COUNT(DISTINCT question_id) FROM answer_records WHERE user_id = ? AND node_id = ?").get(userId, nodeId)["COUNT(DISTINCT question_id)"] || 0;
  const totalCorrect = db.prepare("SELECT COUNT(DISTINCT question_id) FROM answer_records WHERE user_id = ? AND node_id = ? AND is_correct = 1").get(userId, nodeId)["COUNT(DISTINCT question_id)"] || 0;
  const totalNodeQuestions = db.prepare("SELECT COUNT(*) FROM question_bank_items WHERE node_id = ?").get(nodeId)["COUNT(*)"] || 0;
  const result = evaluateMastery(weightedAnswers, stats.bkt_p_know, totalDistinct, totalCorrect, totalNodeQuestions);

  // 计算下一难度
  let nextDifficulty = stats.current_difficulty || 2;
  if (window.length >= 3) {
    const windowRate = window.filter(w => w.isCorrect).length / window.length;
    if (windowRate >= 0.8 && window.length >= 5) nextDifficulty = Math.min(3, nextDifficulty + 1);
    else if (windowRate <= 0.2 && window.length >= 3) nextDifficulty = Math.max(1, nextDifficulty - 1);
  }

  // 写入状态
  const pKnow = (result.mechanism === 'bkt' || result.mechanism === 'all_correct') ? result.pKnow : stats.bkt_p_know;
  db.prepare(`
    UPDATE student_node_stats SET
      current_difficulty = ?,
      answer_window = ?,
      total_answered = (SELECT COUNT(DISTINCT question_id) FROM answer_records WHERE user_id = ? AND node_id = ?),
      total_correct = (SELECT COUNT(DISTINCT question_id) FROM answer_records WHERE user_id = ? AND node_id = ? AND is_correct = 1),
      consecutive_correct = ?,
      bkt_p_know = ?,
      weighted_rate = ?,
      mastered = ?,
      mastered_at = CASE WHEN ? = 1 AND mastered = 0 THEN datetime('now') ELSE mastered_at END
    WHERE user_id = ? AND node_id = ?
  `).run(
    nextDifficulty,
    JSON.stringify(window),
    userId, nodeId,
    userId, nodeId,
    result.consecutiveCorrect,
    pKnow,
    result.weightedRate,
    result.mastered ? 1 : 0,
    result.mastered ? 1 : 0,
    userId,
    nodeId,
  );

  return {
    mastered: result.mastered,
    weightedRate: result.weightedRate,
    pKnow: pKnow,
    mechanism: result.mechanism,
    currentDifficulty: nextDifficulty,
    totalAnswered: db.prepare(
      "SELECT COUNT(DISTINCT question_id) FROM answer_records WHERE user_id = ? AND node_id = ?"
    ).get(userId, nodeId)['COUNT(DISTINCT question_id)'] || 0,
    totalCorrect: db.prepare(
      "SELECT COUNT(DISTINCT question_id) FROM answer_records WHERE user_id = ? AND node_id = ? AND is_correct = 1"
    ).get(userId, nodeId)['COUNT(DISTINCT question_id)'] || 0,
  };
}

export { BKT, HEURISTIC as CONFIG };
