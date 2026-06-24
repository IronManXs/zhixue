/**
 * 模板解析器
 * 解析教师上传的 Excel 模板文件（9 字段）
 * 支持 .xlsx 格式
 */
import XLSX from 'xlsx';
import { validateTemplateRow, TYPE_MAP_REVERSE } from '../utils/validators.js';

// 期望的列名（支持中英文混合）
const EXPECTED_COLUMNS = [
  '所属章节', '知识考点', '题型', '难度',
  '题干', '选项', '答案', '考点分析', '答案解析', '延伸拓展',
];

// 列名容错映射（常见变体）
const COLUMN_ALIASES = {
  '所属章节': ['所属章节', '章节', '章', 'chapter'],
  '知识考点': ['知识考点', '考点', '知识点', 'knowledge_point', 'knowledge point'],
  '题型': ['题型', '类型', 'type', 'question_type'],
  '难度': ['难度', '难易程度', 'difficulty'],
  '题干': ['题干', '题目内容', '题目', '内容', 'stem', 'question'],
  '选项': ['选项', 'options', 'choice', 'choices'],
  '答案': ['答案', 'answer', 'correct'],
  '考点分析': ['考点分析', '分析', 'analysis'],
  '答案解析': ['答案解析', '解析', '讲解', 'explanation'],
  '延伸拓展': ['延伸拓展', '拓展', '延伸', 'extension'],
};

/**
 * 解析 Excel 模板文件
 * @param {string} filePath - .xlsx 文件路径
 * @returns {{ rows: Array, errors: Array }}
 *   rows: 标准化后的题目数组
 *   errors: 解析/校验错误数组
 */
export function parseExcelTemplate(filePath) {
  const workbook = XLSX.readFile(filePath);
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    return { rows: [], errors: ['Excel 文件中没有工作表'] };
  }

  const sheet = workbook.Sheets[sheetName];
  const rawData = XLSX.utils.sheet_to_json(sheet, { defval: '' });

  if (rawData.length === 0) {
    return { rows: [], errors: ['工作表中没有数据'] };
  }

  // 列名匹配：从第一行（表头）推断实际列名到标准列名的映射
  const headerRow = Object.keys(rawData[0]);
  const columnMap = buildColumnMap(headerRow);

  // 检查必填列是否都有（「选项」列可选）
  const optionalColumns = new Set(['选项']);
  const missingColumns = EXPECTED_COLUMNS.filter(c => !optionalColumns.has(c) && !columnMap.get(c));
  if (missingColumns.length > 0) {
    return {
      rows: [],
      errors: [`缺少必要列: ${missingColumns.join(', ')}。模板列名应为: ${EXPECTED_COLUMNS.join(', ')}`],
    };
  }

  const rows = [];
  const errors = [];

  for (let i = 0; i < rawData.length; i++) {
    const rawRow = rawData[i];
    const mapped = {};
    for (const [stdName] of columnMap) {
      mapped[stdName] = rawRow[columnMap.get(stdName)] || '';
    }

    // 跳过完全空行
    if (EXPECTED_COLUMNS.every(c => !mapped[c]?.toString().trim())) {
      continue;
    }

    const result = validateTemplateRow(
      {
        chapter: mapped['所属章节'],
        knowledgePoint: mapped['知识考点'],
        type: mapped['题型'],
        difficulty: mapped['难度'],
        stem: mapped['题干'] || '',
        optionsCell: mapped['选项'] || '',
        answer: mapped['答案'],
        analysis: mapped['考点分析'],
        explanation: mapped['答案解析'],
        extension: mapped['延伸拓展'],
      },
      i + 2, // 行号 = Excel 行号（表头占第 1 行）
    );

    if (result.valid) {
      const normalized = result.normalized;
      normalized._excelRow = i + 2; // 保存原始 Excel 行号
      rows.push(normalized);
    } else {
      errors.push(...result.errors);
    }
  }

  return { rows, errors };
}

/**
 * 将表头列名映射到标准列名
 */
function buildColumnMap(headerColumns) {
  const map = new Map();

  for (const [stdName, aliases] of Object.entries(COLUMN_ALIASES)) {
    for (const col of headerColumns) {
      const colClean = col.trim().toLowerCase();
      if (aliases.some(a => colClean === a.toLowerCase() || colClean.includes(a.toLowerCase()))) {
        map.set(stdName, col);
        break;
      }
    }
  }

  return map;
}
