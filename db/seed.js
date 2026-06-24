/**
 * 测试种子数据生成
 * 用法：node db/seed.js
 */
import { getDb, transaction } from './index.js';
import { createHash } from 'node:crypto';

function stemHash(text) {
  return createHash('md5').update(text.replace(/\s+/g, '')).digest('hex');
}

function seed() {
  const db = getDb();

  transaction((txDb) => {
    // 1. 创建教师和管理员用户
    txDb.prepare(`INSERT OR IGNORE INTO users (id, username, password_hash, real_name, role) VALUES (1, 'admin', 'admin123', '管理员', 'admin')`).run();
    txDb.prepare(`INSERT OR IGNORE INTO users (id, username, password_hash, real_name, role, managed_class_ids) VALUES (2, 'teacher1', 'teacher123', '张老师', 'teacher', '[1,2]')`).run();

    // 2. 创建知识地图（关联 teacher1）
    txDb.prepare(`INSERT OR IGNORE INTO knowledge_maps (id, name, subject, created_by) VALUES (1, '计算机组成原理', '计算机', 2)`).run();
    txDb.prepare(`INSERT OR IGNORE INTO knowledge_maps (id, name, subject, created_by) VALUES (2, '数据结构基础', '计算机', 2)`).run();

    // 3. 创建班级（不再绑定地图）
    txDb.prepare(`INSERT OR IGNORE INTO classes (id, grade, class_name) VALUES (1, '2024级', '计算机1班')`).run();
    txDb.prepare(`INSERT OR IGNORE INTO classes (id, grade, class_name) VALUES (2, '2024级', '计算机2班')`).run();

    // 4. 创建学生用户（依赖班级）
    txDb.prepare(`INSERT OR IGNORE INTO users (id, username, password_hash, real_name, role, class_id, student_number) VALUES (3, 'zhangwei1', '123456', '张伟', 'student', 1, 'G2024001')`).run();
    txDb.prepare(`INSERT OR IGNORE INTO users (id, username, password_hash, real_name, role, class_id, student_number) VALUES (4, 'zhangwei2', '123456', '张伟', 'student', 1, 'G2024005')`).run();
    txDb.prepare(`INSERT OR IGNORE INTO users (id, username, password_hash, real_name, role, class_id, student_number) VALUES (5, 'lisi', '123456', '李四', 'student', 2, 'G2024002')`).run();

    // 5. 创建知识节点 —— 计算机组成原理
    const nodes = [
      ['第一章 计算机系统概述', '计算机发展历程'],
      ['第一章 计算机系统概述', '计算机系统组成'],
      ['第一章 计算机系统概述', '计算机性能指标'],
      ['第二章 数据表示与运算', '进位计数制'],
      ['第二章 数据表示与运算', '定点数的表示'],
      ['第二章 数据表示与运算', '浮点数的表示'],
      ['第三章 存储系统', '存储器分类'],
      ['第三章 存储系统', 'Cache'],
    ];

    let maxSort = (function*() { let i = 0; while (true) yield i++; })();
    const nodeIds = {};

    for (const [chapter, point] of nodes) {
      const r = txDb.prepare(`
        INSERT INTO knowledge_nodes (map_id, chapter, knowledge_point, sort_order)
        VALUES (1, ?, ?, ?)
      `).run(chapter, point, maxSort.next().value);
      nodeIds[point] = r.lastInsertRowid;
    }

    // 计算同章节节点间的边
    const chapterGroups = {};
    for (const [chapter, point] of nodes) {
      if (!chapterGroups[chapter]) chapterGroups[chapter] = [];
      chapterGroups[chapter].push(point);
    }
    for (const [chapter, points] of Object.entries(chapterGroups)) {
      for (let i = 0; i < points.length; i++) {
        for (let j = i + 1; j < points.length; j++) {
          txDb.prepare(`
            INSERT INTO knowledge_edges (map_id, source_id, target_id)
            VALUES (1, ?, ?)
          `).run(nodeIds[points[i]], nodeIds[points[j]]);
        }
      }
    }

    // 6. 导入测试题目
    const questionData = [
      { node: '计算机发展历程', difficulty: '容易', stem: '世界上第一台电子数字计算机 ENIAC 诞生于哪一年？\nA. 1944\nB. 1945\nC. 1946\nD. 1947', answer: 'C' },
      { node: '计算机发展历程', difficulty: '中等', stem: '以下哪一代计算机开始使用集成电路作为主要电子元件？\nA. 第一代\nB. 第二代\nC. 第三代\nD. 第四代', answer: 'C' },
      { node: 'Cache', difficulty: '困难', stem: 'Cache 的写策略中，以下哪种策略能保证主存数据始终是最新的？\nA. 写直达\nB. 写回\nC. 写分配\nD. 写不分配', answer: 'A' },
      { node: '进位计数制', difficulty: '容易', stem: '十进制数 13 转换为二进制是？\nA. 1011\nB. 1101\nC. 1110\nD. 1001', answer: 'B' },
      { node: '进位计数制', difficulty: '中等', stem: '十六进制数 2F 转换为十进制是？\nA. 45\nB. 47\nC. 49\nD. 51', answer: 'B' },
      { node: '计算机系统组成', difficulty: '中等', stem: '以下哪个部件不属于 CPU 的内部组成部分？\nA. 算术逻辑单元（ALU）\nB. 控制器\nC. 寄存器\nD. 主存储器', answer: 'D' },
      { node: 'Cache', difficulty: '中等', stem: '以下关于 Cache 的描述错误的是？\nA. Cache 是 CPU 和主存之间的高速缓冲存储器\nB. Cache 的容量通常比主存大\nC. Cache 可以提高数据处理速度\nD. Cache 基于程序访问的局部性原理', answer: 'B' },
      { node: '计算机性能指标', difficulty: '容易', stem: '以下哪个指标用于衡量计算机的运算速度？\nA. MIPS\nB. MB\nC. GHz\nD. GB', answer: 'A' },
      { node: '定点数的表示', difficulty: '困难', stem: '在 8 位补码表示中，数值 -128 的补码是？\nA. 10000000\nB. 11111111\nC. 01111111\nD. 00000000', answer: 'A' },
    ];

    for (const q of questionData) {
      const nodeId = nodeIds[q.node];
      const hash = stemHash(q.stem);
      txDb.prepare(`
        INSERT INTO question_bank_items
          (map_id, node_id, difficulty, q_type, stem, stem_hash, options_json,
           answer, analysis, explanation, extension, source_tag, sort_order)
        VALUES (?, ?, ?, 'single_choice', ?, ?, '[]',
                ?, '', '', '', '【教师上传】', 0)
      `).run(1, nodeId, q.difficulty, q.stem, hash, q.answer);
    }

    // 7. 初始化学生节点状态（mark node 4 进位计数制为已掌握用于演示）
    txDb.prepare(`
      INSERT INTO student_node_stats (user_id, node_id, total_answered, total_correct, bkt_p_know, mastered)
      VALUES (3, 4, 2, 2, 0.92, 1)
    `).run();

    console.log('[seed] 种子数据生成完成');
  });
}

seed();
