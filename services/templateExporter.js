/**
 * 模板导出器
 * 导出 9 字段 Excel 模板供教师整理题目
 */
import XLSX from 'xlsx';
import path from 'node:path';

const HEADERS = [
  '所属章节',
  '知识考点',
  '题型',
  '难度',
  '题干',
  '选项',
  '答案',
  '考点分析',
  '答案解析',
  '延伸拓展',
];

// 题型下拉枚举（数据验证用）
const TYPE_VALUES = ['单选题', '多选题', '判断题'];
const DIFFICULTY_VALUES = ['容易', '中等', '困难'];

/**
 * 导出模板文件
 *
 * @param {string} outputPath - 输出文件路径
 * @param {Array<Object>} [sampleData] - 可选，示例数据行
 * @returns {string} 输出文件路径
 */
export function exportTemplate(outputPath, sampleData = []) {
  const data = sampleData.length > 0 ? sampleData : getDefaultSamples();

  // 构建数据行
  const rows = data.map(item => [
    item.chapter,
    item.knowledgePoint,
    item.type,
    item.difficulty,
    item.stem,
    item.optionsCell || '',
    item.answer,
    item.analysis,
    item.explanation,
    item.extension,
  ]);

  // 在工作簿第一行插入表头
  const wsData = [HEADERS, ...rows];

  const ws = XLSX.utils.aoa_to_sheet(wsData);

  // 设置列宽
  ws['!cols'] = [
    { wch: 20 },  // 所属章节
    { wch: 20 },  // 知识考点
    { wch: 10 },  // 题型
    { wch: 8 },   // 难度
    { wch: 40 },  // 题干
    { wch: 35 },  // 选项
    { wch: 10 },  // 答案
    { wch: 30 },  // 考点分析
    { wch: 40 },  // 答案解析
    { wch: 30 },  // 延伸拓展
  ];

  // 添加数据验证（下拉选择）
  // 题型列（C列）和难度列（D列）
  ws['!dataValidations'] = {
    validations: [
      {
        type: 'list',
        formula1: `"${TYPE_VALUES.join(',')}"`,
        ranges: `C2:C1048576`,  // 忽略表头
      },
      {
        type: 'list',
        formula1: `"${DIFFICULTY_VALUES.join(',')}"`,
        ranges: `D2:D1048576`,
      },
    ],
  };

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '题目模板');

  // 冻结首行
  ws['!freeze'] = { x: 0, y: 1 };

  XLSX.writeFile(wb, outputPath, { bookType: 'xlsx' });

  return outputPath;
}

/**
 * 返回默认示例数据（含三种题型）
 */
function getDefaultSamples() {
  return [
    {
      chapter: '示例：第一章 数据结构基础',
      knowledgePoint: '栈',
      type: '单选题',
      difficulty: '容易',
      stem: '以下哪个是栈（Stack）的核心特点？',
      optionsCell: 'A. 先进先出\nB. 后进先出\nC. 按关键字排序\nD. 随机存取',
      answer: 'B',
      analysis: '考查栈的基本定义和特点。',
      explanation: '栈是一种后进先出（LIFO）的数据结构，只允许在一端进行插入和删除操作。',
      extension: '栈在函数调用、表达式求值中有广泛应用。',
    },
    {
      chapter: '示例：第一章 数据结构基础',
      knowledgePoint: '队列',
      type: '多选题',
      difficulty: '中等',
      stem: '以下关于队列的描述，正确的有？',
      optionsCell: 'A. 队列是一种先进先出的线性表\nB. 队列只能在队尾插入元素\nC. 循环队列可以解决假溢出问题\nD. 队列的入队和出队操作都在同一端进行',
      answer: 'ABC',
      analysis: '考查队列的定义、操作特性和循环队列的优势。',
      explanation: '队列的特点是先进先出（FIFO），在队尾插入、队头删除。循环队列通过取模运算复用已出队的空间。',
      extension: '队列广泛应用于任务调度、缓冲区管理、广度优先搜索等场景。',
    },
    {
      chapter: '示例：第一章 数据结构基础',
      knowledgePoint: '线性表',
      type: '判断题',
      difficulty: '困难',
      stem: '线性表的顺序存储结构在插入和删除元素时，平均需要移动约一半的元素。',
      optionsCell: '',
      answer: '正确',
      analysis: '考查顺序存储结构的插入/删除操作的时间复杂度。',
      explanation: '在顺序表中插入或删除一个元素，平均需要移动 n/2 个元素，时间复杂度为 O(n)。',
      extension: '链式存储结构在插入和删除时不需要移动元素，但无法随机存取。',
    },
  ];
}
