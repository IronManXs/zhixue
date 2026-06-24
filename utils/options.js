/**
 * 选项提取工具函数
 * 集中管理从题干/选项单元格中提取选项的逻辑
 */

/**
 * 从文本中提取选项
 * 匹配格式：A. xxx 或 A、xxx 或 A) xxx 或 A．xxx
 * @param {string} text - 包含选项的文本
 * @returns {Array<{label:string,text:string}>} 选项数组，提取失败返回空数组
 */
export function extractOptionsFromStem(text) {
  // 统一换行符（Excel 可能使用 \r\n）
  let normalized = text.replace(/\r\n/g, '\n');
  // 处理用 | 分隔的选项（如 "A. xxx|B. xxx|C. xxx"），转为换行分隔
  normalized = normalized.replace(/\|/g, '\n');
  const optionRegex = /^([A-D])[.、)．]\s*(.+)$/gm;
  const options = [];
  let match;
  while ((match = optionRegex.exec(normalized)) !== null) {
    options.push({ label: match[1], text: match[2].trim() });
  }
  // 必须至少找到 2 个连续选项才认为是有效的选项提取
  if (options.length >= 2) {
    const labels = options.map(o => o.label);
    const expected = 'ABCDE';
    const startIdx = expected.indexOf(labels[0]);
    if (startIdx >= 0 && labels.every((l, i) => expected[startIdx + i] === l)) {
      return options;
    }
  }
  return [];
}

/**
 * 综合解析选项：优先从「选项」单元格提取，失败则回退到题干提取
 * @param {string} type - 题型 (single_choice / multi_choice / judge)
 * @param {string} stem - 题干文本
 * @param {string} [optionsCell] - Excel 中「选项」列的原始文本
 * @returns {{ options: Array<{label:string,text:string}>, fromCell: boolean, needsReview: boolean }}
 */
export function parseOptions(type, stem, optionsCell) {
  // 判断题直接返回固定选项
  if (type === 'judge') {
    return { options: [{ label: 'A', text: '正确' }, { label: 'B', text: '错误' }], fromCell: false, needsReview: false };
  }

  let options = [];
  let fromCell = false;

  // 1. 优先从「选项」单元格提取
  if (optionsCell && optionsCell.trim()) {
    options = extractOptionsFromStem(optionsCell.trim());
    if (options.length > 0) fromCell = true;
  }

  // 2. 失败则回退到题干提取
  if (options.length === 0 && stem) {
    options = extractOptionsFromStem(stem);
  }

  // 3. 仍失败 → 需要教师审核
  const needsReview = options.length === 0;

  return { options, fromCell, needsReview };
}
