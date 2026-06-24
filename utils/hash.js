/**
 * 哈希工具
 */
import { createHash } from 'node:crypto';

/**
 * 计算题干 MD5 哈希（用于去重）
 * @param {string} stem
 * @returns {string} 32 位十六进制 MD5
 */
export function stemHash(stem) {
  return createHash('md5')
    .update(stem.replace(/\s+/g, ''))  // 去空格后计算，容忍空白差异
    .digest('hex');
}
