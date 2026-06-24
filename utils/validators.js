/**
 * 字段校验器
 */

// 允许的题型
export const VALID_TYPES = new Set(['单选题', '多选题', '判断题']);

// 题型 → 内部编码映射
export const TYPE_MAP = {
  '单选题': 'single_choice',
  '多选题': 'multi_choice',
  '判断题': 'judge',
};

// 题型逆映射
export const TYPE_MAP_REVERSE = {
  'single_choice': '单选题',
  'multi_choice': '多选题',
  'judge': '判断题',
};

// 允许的难度
export const VALID_DIFFICULTIES = new Set(['容易', '中等', '困难']);

// 难度 → 数值映射
export const DIFFICULTY_LEVEL = { '容易': 1, '中等': 2, '困难': 3 };
export const LEVEL_DIFFICULTY = { 1: '容易', 2: '中等', 3: '困难' };

// 答案格式校验
const SINGLE_CHOICE_ANSWER = /^[A-D]$/;
const MULTI_CHOICE_ANSWER = /^[A-D]{2,5}$/;
const JUDGE_ANSWER = /^(正确|错误|对|错|√|×|T|F)$/;

/**
 * 校验模板中的一行数据
 * @param {Object} row - { chapter, knowledgePoint, type, difficulty, stem, answer, analysis, explanation, extension }
 * @param {number} rowIndex - 行号（从 1 开始），用于错误定位
 * @returns {{ valid: boolean, errors: string[], normalized: Object|null }}
 */
export function validateTemplateRow(row, rowIndex) {
  const errors = [];

  // 必填字段检查
  if (!row.chapter?.trim()) errors.push(`[第${rowIndex}行] 所属章节为空`);
  if (!row.knowledgePoint?.trim()) errors.push(`[第${rowIndex}行] 知识考点为空`);
  if (!row.stem?.trim()) errors.push(`[第${rowIndex}行] 题目内容为空`);

  // 题型校验
  if (!row.type || !VALID_TYPES.has(row.type)) {
    errors.push(`[第${rowIndex}行] 题型不合法: "${row.type}"，仅允许 单选题/多选题/判断题`);
  }

  // 难度校验
  if (!row.difficulty || !VALID_DIFFICULTIES.has(row.difficulty)) {
    errors.push(`[第${rowIndex}行] 难度不合法: "${row.difficulty}"，仅允许 容易/中等/困难`);
  }

  // 答案格式校验（根据题型）
  if (row.type === '单选题') {
    if (!SINGLE_CHOICE_ANSWER.test(row.answer?.trim())) {
      errors.push(`[第${rowIndex}行] 单选题答案格式错误: "${row.answer}"，应为单个字母 A-D`);
    }
  } else if (row.type === '多选题') {
    // 多选题答案需要按字母序排列以便比较
    const normalized = [...(row.answer?.trim()?.toUpperCase() || '')]
      .filter(c => /^[A-D]$/.test(c))
      .sort()
      .join('');
    if (normalized.length < 2) {
      errors.push(`[第${rowIndex}行] 多选题答案格式错误: "${row.answer}"，应为 2-5 个字母 A-D`);
    }
  } else if (row.type === '判断题') {
    const normalized = normalizeJudgeAnswer(row.answer);
    if (!normalized) {
      errors.push(`[第${rowIndex}行] 判断题答案格式错误: "${row.answer}"，应为 正确/错误/对/错/√/×`);
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, normalized: null };
  }

  // 标准化输出
  return {
    valid: true,
    errors: [],
    normalized: {
      chapter: row.chapter.trim(),
      knowledgePoint: row.knowledgePoint.trim(),
      type: TYPE_MAP[row.type],
      difficulty: row.difficulty,
      stem: row.stem.trim(),
      optionsCell: (row.optionsCell || '').trim(),
      answer: normalizeAnswer(row.type, row.answer),
      analysis: (row.analysis || '').trim(),
      explanation: (row.explanation || '').trim(),
      extension: (row.extension || '').trim(),
    },
  };
}

/**
 * 标准化答案
 */
function normalizeAnswer(type, answer) {
  if (type === '判断题') {
    return normalizeJudgeAnswer(answer);
  }
  if (type === '多选题') {
    return [...answer.trim().toUpperCase()]
      .filter(c => /^[A-D]$/.test(c))
      .sort()
      .join('');
  }
  return answer.trim().toUpperCase();
}

/**
 * 标准化判断题答案
 */
function normalizeJudgeAnswer(answer) {
  const a = answer.trim();
  if (/^(正确|对|√|T)$/i.test(a)) return '正确';
  if (/^(错误|错|×|F)$/i.test(a)) return '错误';
  return null;
}
