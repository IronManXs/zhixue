/**
 * 数据库单例访问层
 * 所有模块通过此文件获取 db 实例，确保单例
 */
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

// 数据库路径优先级：环境变量 → 项目默认 → 相对 CWD 兜底
const DB_PATH = process.env.DB_PATH
  || path.resolve(__dirname, '..', 'zhixue.db');

/** @type {import('node:sqlite').DatabaseSync | null} */
let _db = null;

/**
 * 获取数据库实例（单例，懒初始化）
 */
export function getDb() {
  if (!_db) {
    _db = new DatabaseSync(DB_PATH);
    _db.exec('PRAGMA journal_mode = WAL');
    _db.exec('PRAGMA foreign_keys = ON');
  }
  return _db;
}

/**
 * 关闭数据库连接（一般在应用关闭时调用）
 */
export function closeDb() {
  if (_db) {
    _db.close();
    _db = null;
  }
}

/**
 * 辅助函数：事务包装器
 * @param {Function} fn - 事务内执行的函数
 * @returns {*} fn 的返回值
 */
export function transaction(fn) {
  const db = getDb();
  db.exec('BEGIN');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
