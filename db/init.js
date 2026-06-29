/**
 * 数据库初始化脚本
 * 可用作 CLI：node db/init.js
 * 也由 server.js 在启动时自动调用
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

const DB_PATH = process.env.DB_PATH || path.resolve(__dirname, '..', 'zhixue.db');
const SCHEMA_PATH = path.resolve(__dirname, 'schema.sql');

/**
 * 初始化数据库 — 建表 + 创建管理员
 * @param {string} [dbPath] 数据库路径，留空使用默认
 * @returns {{ created: boolean }} 是否首次创建
 */
export function initDatabase(dbPath) {
  const absPath = path.resolve(dbPath || DB_PATH);
  const isNew = !fs.existsSync(absPath);

  const db = new DatabaseSync(absPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');

  // 读取并执行 schema.sql
  const schema = fs.readFileSync(SCHEMA_PATH, 'utf-8');
  const cleaned = schema
    .split('\n')
    .filter(line => !line.trimStart().startsWith('--'))
    .join('\n');
  db.exec(cleaned);

  // 创建默认管理员（仅首次）
  const existing = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
  if (!existing) {
    db.prepare(`INSERT OR IGNORE INTO users (id, username, password_hash, real_name, role)
                 VALUES (1, 'admin', 'admin123', '管理员', 'admin')`).run();
  }

  // 创建或更新 system_settings 表结构（兼容旧库）
  db.exec(`
    CREATE TABLE IF NOT EXISTS system_settings (
      key             VARCHAR(64) PRIMARY KEY,
      encrypted_value TEXT NOT NULL,
      iv              TEXT NOT NULL,
      auth_tag        TEXT NOT NULL,
      updated_at      TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `);

  db.close();

  if (isNew) {
    console.log(`[init] 数据库已创建: ${absPath}`);
  }
  return { created: isNew };
}

// CLI 入口
if (process.argv[1] && process.argv[1].endsWith('init.js')) {
  console.log('[init] 正在初始化数据库...');
  initDatabase();
  console.log('[init] 初始化完成，管理员账号: admin / admin123');
  process.exit(0);
}
