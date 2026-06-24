/**
 * 导入管线
 * 模板解析 → 创建/匹配知识节点 → 写入题库 → 生成边 → 返回报告
 */
import { parseExcelTemplate } from './templateParser.js';
import { stemHash } from '../utils/hash.js';
import { parseOptions } from '../utils/options.js';
import { getDb, transaction } from '../db/index.js';

/**
 * 从 Excel 模板导入题目
 * @param {number} mapId - 知识地图 ID
 * @param {string} filePath - .xlsx 文件路径
 * @param {Object} [opts]
 * @param {string} [opts.sourceTag] - 默认为 【教师上传】
 * @returns {{
 *   total: number,
 *   imported: number,
 *   skipped: number,
 *   errors: string[],
 *   nodesCreated: number,
 *   nodesMatched: number,
 * }}
 */
export function importFromTemplate(mapId, filePath, opts = {}) {
  const sourceTag = opts.sourceTag || '【教师上传】';
  const db = getDb();

  // Step 1: 解析模板
  const { rows, errors: parseErrors } = parseExcelTemplate(filePath);
  if (parseErrors.length > 0) {
    return {
      total: 0,
      imported: 0,
      skipped: 0,
      errors: parseErrors,
      nodesCreated: 0,
      nodesMatched: 0,
    };
  }

  if (rows.length === 0) {
    return {
      total: 0,
      imported: 0,
      skipped: 0,
      errors: ['模板中没有有效数据行'],
      nodesCreated: 0,
      nodesMatched: 0,
    };
  }

  // Step 2: 事务内执行导入
  const result = transaction((txDb) => {
    let imported = 0;
    let skipped = 0;
    let nodesCreated = 0;
    let nodesMatched = 0;
    const importErrors = [];
    const importWarnings = [];

    for (const [index, row] of rows.entries()) {
      try {
        // 2a. 查找或创建知识节点
        const nodeId = upsertNode(txDb, mapId, row.chapter, row.knowledgePoint);
        if (nodeId.created) nodesCreated++;

        // 2b. 计算题干哈希
        const hash = stemHash(row.stem);

        // 2c. 检查是否重复（同一节点下相同题干）
        const existing = txDb.prepare(
          `SELECT id FROM question_bank_items WHERE node_id = ? AND stem_hash = ?`
        ).get(nodeId.id, hash);

        if (existing) {
          skipped++;
          continue;
        }

        // 2d. 构建选项 JSON（根据题型）
        const { options: parsedOpts, needsReview } = parseOptions(row.type, row.stem, row.optionsCell);
        const optionsJson = parsedOpts;
        if (needsReview) {
          importWarnings.push({ row: row._excelRow || index + 2, reason: '选项提取失败，题目已导入但选项为空，请教师审订补充', data: row });
        }

        // 2e. 插入题目
        txDb.prepare(`
          INSERT INTO question_bank_items
            (map_id, node_id, difficulty, q_type, stem, stem_hash,
             options_json, answer, analysis, explanation, extension, source_tag, sort_order)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          mapId,
          nodeId.id,
          row.difficulty,
          row.type,
          row.stem,
          hash,
          JSON.stringify(optionsJson),
          row.answer,
          row.analysis,
          row.explanation,
          row.extension,
          sourceTag,
          0,
        );

        imported++;
      } catch (err) {
        importErrors.push({ row: row._excelRow || index + 2, reason: err.message, data: row });
      }
    }

    // Step 3: 生成知识节点之间的边（同章节互联）
    generateEdges(txDb, mapId);

    // Step 4: nodesMatched = 总行数中节点已存在的数量
    // 从循环中已追踪（总行数 - 新创建节点数），但需要考虑去重跳过的行
    // 精确计算：总节点数（既有+新建） - 新建数 - 地图原本的基线
    // 更简单的记账方式：total - skipped 条有效导入中，新创建 = nodesCreated，其余为匹配
    const effectiveRows = rows.length - skipped;
    nodesMatched = effectiveRows - nodesCreated;
    if (nodesMatched < 0) nodesMatched = 0;

    return {
      total: rows.length,
      imported,
      skipped,
      nodesCreated,
      nodesMatched,
      errors: importErrors,
      warnings: importWarnings,
    };
  });

  return result;
}

/**
 * 查找或创建知识节点
 */
function upsertNode(db, mapId, chapter, knowledgePoint) {
  const existing = db.prepare(
    `SELECT id FROM knowledge_nodes WHERE map_id = ? AND chapter = ? AND knowledge_point = ?`
  ).get(mapId, chapter, knowledgePoint);

  if (existing) {
    return { id: existing.id, created: false };
  }

  // 获取当前章节的最大 sort_order
  const maxSort = db.prepare(
    `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM knowledge_nodes WHERE map_id = ? AND chapter = ?`
  ).get(mapId, chapter);

  const result = db.prepare(`
    INSERT INTO knowledge_nodes (map_id, chapter, knowledge_point, sort_order)
    VALUES (?, ?, ?, ?)
  `).run(mapId, chapter, knowledgePoint, maxSort.next);

  return { id: Number(result.lastInsertRowid), created: true };
}

/**
 * 为同章节的节点生成边（互联）
 */
function generateEdges(db, mapId) {
  // 获取地图中所有节点，按章节分组
  const nodes = db.prepare(
    `SELECT id, chapter, knowledge_point FROM knowledge_nodes WHERE map_id = ? ORDER BY chapter, id`
  ).all(mapId);

  // 按章节分组
  const groups = {};
  for (const node of nodes) {
    if (!groups[node.chapter]) groups[node.chapter] = [];
    groups[node.chapter].push(node.id);
  }

  // 每组内两两连接（无向图，存 source < target 避免重复）
  for (const chapter of Object.keys(groups)) {
    const ids = groups[chapter];
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        try {
          db.prepare(`
            INSERT OR IGNORE INTO knowledge_edges (map_id, source_id, target_id)
            VALUES (?, ?, ?)
          `).run(mapId, ids[i], ids[j]);
        } catch {
          // 忽略重复
        }
      }
    }
  }
}

/**
 * 计算地图中的节点总数
 */
function countNodes(db, mapId) {
  const row = db.prepare(
    `SELECT COUNT(*) AS cnt FROM knowledge_nodes WHERE map_id = ?`
  ).get(mapId);
  return row.cnt;
}

export { parseExcelTemplate } from './templateParser.js';
