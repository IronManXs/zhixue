/**
 * 数据库初始化脚本
 * 用法：node db/init.js
 * 读取 schema.sql 建表，写入 zhixue.db（路径由 .env 的 DB_PATH 控制）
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

function initDb() {
  const absPath = path.resolve(DB_PATH);
  if (fs.existsSync(absPath)) {
    console.log(`[init] 删除旧数据库: ${absPath}`);
    fs.unlinkSync(absPath);
  }

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');

  // 读取整个 schema.sql 一次性执行
  const schema = fs.readFileSync(SCHEMA_PATH, 'utf-8');
  
  // 去掉单行注释（-- 开头的行）
  const cleaned = schema
    .split('\n')
    .filter(line => !line.trimStart().startsWith('--'))
    .join('\n');

  try {
    db.exec(cleaned);
    console.log(`[init] 数据库路径: ${absPath}`);
    console.log('[init] schema.sql 执行成功');
  } catch (err) {
    console.error('[init] schema 执行失败:', err.message);
    process.exit(1);
  }

  // 验证建表结果
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
  ).all();

  console.log(`[init] 建表完成，共 ${tables.length} 张表：`);
  for (const t of tables) {
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM [${t.name}]`).get();
    console.log(`       ${t.name} (${row.cnt} 行)`);
  }

  // 验证索引
  const indexes = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%' ORDER BY name"
  ).all();
  console.log(`[init] 索引 ${indexes.length} 个`);

  db.close();
  console.log('[init] 数据库初始化完成');
}

initDb();
