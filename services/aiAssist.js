/**
 * AI 帮加练
 *
 * 功能：
 *   1. 构建 prompt（包含学生近期答题记录，防止重复）
 *   2. 调用 DeepSeek API
 *   3. 清洗 AI 返回数据
 *   4. 三层去重（精确匹配 → N-gram 模糊匹配 → prompt 源头预防）
 *   5. 写入 student_ai_questions
 */
import axios from 'axios';
import { getDb } from '../db/index.js';
import { stemHash } from '../utils/hash.js';
import { extractOptionsFromStem } from '../utils/options.js';

// N-gram 模糊匹配阈值
const FUZZY_THRESHOLD = 0.65;

/**
 * 构建 AI 帮加练的 prompt
 *
 * @param {Object} opts
 * @param {string} opts.subject - 学科名
 * @param {string} opts.knowledgePoint - 知识考点
 * @param {string} opts.chapter - 所属章节
 * @param {Array} opts.recentAnswers - [{ stem, difficulty, isCorrect }, ...]
 * @param {string[]} opts.existingStems - 已有题目的题干列表（防重复）
 * @param {number} opts.targetDifficulty - 1/2/3 对应 容易/中等/困难
 * @returns {string} prompt
 */
export function buildAssistPrompt({
  subject,
  knowledgePoint,
  chapter,
  recentAnswers = [],
  existingStems = [],
  targetDifficulty = 2,
}) {
  const difficultyLabel = ['容易', '中等', '困难'][targetDifficulty - 1] || '中等';

  // 学生答题记录描述
  const answerLines = recentAnswers
    .map((a, i) => `题目${i + 1}：【${a.stem}】，回答：【${a.isCorrect ? '正确' : '错误'}】`)
    .join('\n');

  // 已有题目列表（防重复提示）
  const existingBullets = existingStems
    .map(s => `- ${s}`)
    .join('\n');

  return `你是一位中职${subject}教师。
学生正在复习「${chapter} — ${knowledgePoint}」知识点。

该知识点已有的题目如下（请确保新题目与之不重复）：
${existingBullets || '（暂无）'}

学生已做的答题记录如下：
${answerLines || '（暂无答题记录，请直接出题）'}

请分析学生对「${knowledgePoint}」的掌握情况，然后给学生出一道${difficultyLabel}难度的单选题。

你必须严格按以下 JSON 格式返回，只返回纯 JSON，不作多余回答：
{
  "stem": "题目内容（含 A. xxx B. xxx C. xxx D. xxx 四个选项）",
  "answer": "正确选项字母（A/B/C/D）",
  "difficulty": "${difficultyLabel}",
  "analysis": "考点分析",
  "explanation": "答案解析",
  "extension": "延伸拓展"
}`;
}

/**
 * 调用 DeepSeek API 获取 AI 生成题目
 *
 * @param {string} prompt
 * @returns {Promise<Object>} raw AI response
 */
export async function callAIAssist(prompt) {
  const apiKey = process.appApiKey || process.env.DEEPSEEK_API_KEY;
  const baseUrl = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1';

  if (!apiKey || apiKey === 'your-key-here' || apiKey === 'your-api-key-here') {
    throw new Error('请管理员在控制台配置 DeepSeek API 密钥');
  }

  try {
    const response = await axios.post(
      `${baseUrl}/chat/completions`,
      {
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.7,
        max_tokens: 1024,
      },
      {
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        timeout: 30000,
      },
    );

    const content = response.data?.choices?.[0]?.message?.content || '';
    return parseAiResponse(content);
  } catch (err) {
    console.error('[aiAssist] API 调用失败:', err.message);
    // fallback: 返回模拟数据
    return getMockAiResponse(prompt);
  }
}

/**
 * 解析/清洗 AI 返回内容
 * 处理各种格式容错
 *
 * @param {string} content - AI 原始返回文本
 * @returns {{ stem, answer, difficulty, analysis, explanation, extension }}
 */
function parseAiResponse(content) {
  // Step 1: 尝试提取 JSON 块（处理 markdown 包裹、多余文字等）
  let jsonStr = content.trim();

  // 去除 ```json 和 ``` 包裹
  const jsonMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (jsonMatch) {
    jsonStr = jsonMatch[1].trim();
  }

  // 尝试从文本中提取 { ... } 部分
  const braceMatch = jsonStr.match(/\{[\s\S]*\}/);
  if (braceMatch) {
    jsonStr = braceMatch[0];
  }

  // Step 2: 解析 JSON
  let parsed;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    // 尝试修复常见问题
    jsonStr = jsonStr
      .replace(/'/g, '"')           // 单引号 → 双引号
      .replace(/(\w+):/g, '"$1":')  // 未加引号的 key
      .replace(/,\s*}/g, '}')      // 尾部逗号
      .replace(/,\s*\]/g, ']');    // 数组尾部逗号
    try {
      parsed = JSON.parse(jsonStr);
    } catch {
      throw new Error('AI 返回数据无法解析为 JSON');
    }
  }

  // Step 3: 校验必填字段
  const required = ['stem', 'answer'];
  for (const field of required) {
    if (!parsed[field]?.toString().trim()) {
      throw new Error(`AI 返回缺少必填字段: ${field}`);
    }
  }

  // Step 4: 标准化
  return {
    stem: parsed.stem.trim(),
    answer: parsed.answer.trim().toUpperCase().replace(/[^A-D]/g, ''),
    difficulty: ['容易', '中等', '困难'].includes(parsed.difficulty)
      ? parsed.difficulty
      : '中等',
    analysis: (parsed.analysis || '').trim(),
    explanation: (parsed.explanation || '').trim(),
    extension: (parsed.extension || '').trim(),
  };
}

/**
 * 三层去重
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} nodeId
 * @param {{ stem: string }} aiQuestion - AI 生成的题目
 * @returns {{ isDuplicate: boolean, reason?: string, matchedStem?: string }}
 */
export function dedupAgainstBank(db, nodeId, aiQuestion) {
  // 第一层：精确匹配（MD5）
  const hash = stemHash(aiQuestion.stem);
  const exact = db.prepare(
    `SELECT id, stem FROM question_bank_items WHERE node_id = ? AND stem_hash = ?`
  ).get(nodeId, hash);

  if (exact) {
    return { isDuplicate: true, reason: 'exact_duplicate', matchedStem: exact.stem };
  }

  // 第二层：N-gram 模糊匹配
  // 取当前节点所有教师题题干
  const allStems = db.prepare(
    `SELECT stem FROM question_bank_items WHERE node_id = ?`
  ).all(nodeId).map(r => r.stem);

  const aiGrams = getNGrams(normalizeStem(aiQuestion.stem), 3);

  for (const existingStem of allStems) {
    const existingGrams = getNGrams(normalizeStem(existingStem), 3);
    const intersection = new Set([...aiGrams].filter(g => existingGrams.has(g)));
    const union = new Set([...aiGrams, ...existingGrams]);
    const similarity = intersection.size / union.size;

    if (similarity >= FUZZY_THRESHOLD) {
      return {
        isDuplicate: true,
        reason: 'fuzzy_duplicate',
        matchedStem: existingStem,
        similarity: Math.round(similarity * 100) / 100,
      };
    }
  }

  return { isDuplicate: false };
}

/**
 * 保存 AI 生成题目（经过去重和字段补充）
 *
 * @param {number} userId
 * @param {number} nodeId
 * @param {Object} aiResult - 清洗后的 AI 生成题
 * @param {number} [sessionId]
 * @returns {{ id: number|null, skipped: boolean, reason?: string }}
 */
export function saveAIAssistQuestion(userId, nodeId, aiResult, sessionId) {
  const db = getDb();

  // 去重检查
  const dedupResult = dedupAgainstBank(db, nodeId, aiResult);
  if (dedupResult.isDuplicate) {
    return { id: null, skipped: true, reason: dedupResult.reason };
  }

  // 从节点获取 chapter 信息
  const node = db.prepare(
    `SELECT chapter, knowledge_point FROM knowledge_nodes WHERE id = ?`
  ).get(nodeId);

  // 从题干提取选项
  const options = extractOptionsFromStem(aiResult.stem);

  // 写入 student_ai_questions
  const result = db.prepare(`
    INSERT INTO student_ai_questions
      (user_id, node_id, difficulty, stem, options_json, answer,
       analysis, explanation, extension, source_tag, session_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '【AI生成】', ?)
  `).run(
    userId,
    nodeId,
    aiResult.difficulty,
    aiResult.stem,
    JSON.stringify(options),
    aiResult.answer,
    aiResult.analysis,
    aiResult.explanation,
    aiResult.extension,
    sessionId || null,
  );

  return { id: Number(result.lastInsertRowid), skipped: false };
}

/**
 * 完整的 AI 帮加练流程
 *
 * @param {number} userId
 * @param {number} nodeId
 * @param {Object} context - { subject, recentAnswers, sessionId }
 * @returns {Promise<{ success: boolean, question?: Object, error?: string }>}
 */
export async function generateAIAssistQuestion(userId, nodeId, context) {
  const db = getDb();

  // 1. 获取节点信息
  const node = db.prepare(
    `SELECT n.*, m.subject FROM knowledge_nodes n
     JOIN knowledge_maps m ON n.map_id = m.id
     WHERE n.id = ?`
  ).get(nodeId);

  if (!node) {
    return { success: false, error: '知识点节点不存在' };
  }

  // 2. 获取该节点已有题目（教师题），用于 prompt 防重复
  const existingStems = db.prepare(
    `SELECT stem FROM question_bank_items WHERE node_id = ? LIMIT 20`
  ).all(nodeId).map(r => r.stem);

  // 3. 获取学生当前难度
  const stats = db.prepare(
    `SELECT current_difficulty FROM student_node_stats WHERE user_id = ? AND node_id = ?`
  ).get(userId, nodeId);
  const targetDifficulty = stats?.current_difficulty || 2;

  // 4. 构建 prompt
  const prompt = buildAssistPrompt({
    subject: node.subject,
    knowledgePoint: node.knowledge_point,
    chapter: node.chapter,
    recentAnswers: context.recentAnswers || [],
    existingStems,
    targetDifficulty,
  });

  // 5. 调用 AI
  let aiResult;
  try {
    aiResult = await callAIAssist(prompt);
  } catch (err) {
    return { success: false, error: `AI 调用失败: ${err.message}` };
  }

  // 6. 保存（含去重）
  const saveResult = saveAIAssistQuestion(userId, nodeId, aiResult, context.sessionId);

  if (saveResult.skipped) {
    // 如果与已有题重复，尝试重新生成（最多一次）
    const retryPrompt = buildAssistPrompt({
      subject: node.subject,
      knowledgePoint: node.knowledge_point,
      chapter: node.chapter,
      recentAnswers: context.recentAnswers || [],
      existingStems, // 仍然用同样列表，AI 应该避免重复
      targetDifficulty,
    });

    try {
      const retryResult = await callAIAssist(retryPrompt);
      const retrySave = saveAIAssistQuestion(userId, nodeId, retryResult, context.sessionId);
      if (retrySave.skipped) {
        return { success: false, error: 'AI 生成的题目与题库重复，请稍后重试' };
      }
      aiResult = retryResult;
    } catch {
      return { success: false, error: 'AI 重试失败，请稍后重试' };
    }
  }

  // 7. 返回格式化的题目
  return {
    success: true,
    question: {
      id: saveResult.id,
      nodeId,
      type: 'single_choice',
      difficulty: aiResult.difficulty,
      stem: aiResult.stem,
      options: extractOptionsFromStem(aiResult.stem),
      chapter: node.chapter,
      knowledgePoint: node.knowledge_point,
      sourceTag: '【AI生成】',
    },
  };
}

// ==================== 工具函数 ====================


/**
 * 提取文本的 n-gram 特征（用于题干去重）
 */
function getNGrams(text, n) {
  const set = new Set();
  for (let i = 0; i <= text.length - n; i++) {
    set.add(text.substring(i, i + n));
  }
  return set;
}

/**
 * 规范化题干（去空格标点，用于模糊匹配）
 */
function normalizeStem(text) {
  return text
    .replace(/\s+/g, '')
    .replace(/[，。！？、；：""''（）《》【】\n\r\t]/g, '')
    .toLowerCase();
}

/**
 * 开发环境模拟 AI 返回
 */
function getMockAiResponse(prompt) {
  const questions = [
    {
      stem: '以下哪个选项描述了栈（Stack）的核心特性？\nA. 先进先出\nB. 后进先出\nC. 按优先级输出\nD. 随机访问',
      answer: 'B',
      difficulty: '中等',
      analysis: '考查栈的基本定义，栈是一种限定仅在表尾进行插入和删除操作的线性表。',
      explanation: '栈的特点是后进先出（LIFO），最后入栈的元素最先出栈。选项 A 是队列的特性，选项 C 是优先队列的特性，选项 D 是数组的特性。',
      extension: '栈在计算机系统中有广泛应用，如函数调用栈、表达式求值、浏览器后退功能等。',
    },
    {
      stem: '在循环队列中，判断队列满的条件是（其中 front 指向队头，rear 指向队尾的下一个位置，maxSize 为队列容量）：\nA. front == rear\nB. (rear + 1) % maxSize == front\nC. rear - front == maxSize\nD. rear + 1 == front',
      answer: 'B',
      difficulty: '困难',
      analysis: '考查循环队列的判满条件，这是队列实现的重点和难点。',
      explanation: '循环队列中，为了区分队空和队满，通常牺牲一个存储空间。当 (rear + 1) % maxSize == front 时，表示队列已满。选项 A 是队空的条件。',
      extension: '另一种不牺牲存储空间的判满方法是增加一个 size 变量记录当前元素个数。',
    },
    {
      stem: '线性表采用链式存储时，以下哪个操作的时间复杂度是 O(1)？\nA. 在表头插入元素\nB. 在表尾插入元素\nC. 删除指定元素\nD. 按值查找元素',
      answer: 'A',
      difficulty: '中等',
      analysis: '考查链表不同操作的时间复杂度，理解头插法和尾插法的区别。',
      explanation: '单链表在表头插入元素只需修改头指针，时间复杂度 O(1)。在表尾插入需要遍历到最后一个节点，时间复杂度 O(n)。删除指定元素和按值查找都需要遍历，时间复杂度 O(n)。',
      extension: '如果增设尾指针，在表尾插入也可以达到 O(1) 的时间复杂度，这也是循环链表的优势之一。',
    },
  ];

  // 根据 prompt 中的关键词选择题目
  const idx = prompt.includes('栈') ? 0 : prompt.includes('队列') ? 1 : 2;
  return questions[idx];
}

export { parseAiResponse };
