-- =============================================================
-- Claw 智学系统 — 数据库 Schema
-- 设计原则：
--   1. 确定性优先：知识节点由模板字段 (chapter, knowledgePoint) 生成
--   2. 班级隔离：所有查询通过 class_id 过滤，教师按 managed_class_ids 授权
--   3. 学生识别：学号 (student_number) 作为系统内唯一标识，姓名仅用于显示
--   4. 永久记录：answer_records 只追加不删除，支撑"学生评价"功能
--   5. AI 隔离：AI 生成题写入独立表，不污染教师题库
-- =============================================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ===== 1. 班级 =====
CREATE TABLE IF NOT EXISTS classes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id      INTEGER REFERENCES knowledge_maps(id),  -- 可空：班级创建时不绑定地图
    grade       VARCHAR(32) NOT NULL,                -- 年级，如 "2024级"
    class_name  VARCHAR(64) NOT NULL,                -- 班级名，如 "计算机1班"
    UNIQUE(grade, class_name)
);

-- ===== 2. 用户 =====
-- student_number 为系统内唯一标识，real_name 仅用于显示（允许同名）
CREATE TABLE IF NOT EXISTS users (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    username        VARCHAR(64) UNIQUE,
    password_hash   VARCHAR(256),
    real_name       VARCHAR(64) NOT NULL,
    role            VARCHAR(16) NOT NULL CHECK (role IN ('admin', 'teacher', 'student')),
    class_id        INTEGER REFERENCES classes(id),   -- 学生所属班级
    student_number  VARCHAR(32),                       -- 学号（学生必填）
    managed_class_ids TEXT,                            -- 教师所管班级 IDs JSON 数组，如 "[1,2]"
    status          VARCHAR(16) DEFAULT 'active',
    created_at      TEXT DEFAULT (datetime('now', 'localtime')),
    -- ★ (class_id, student_number) 唯一，同名不同学号视为不同人
    UNIQUE(class_id, student_number)
);

-- ===== 3. 知识地图 =====
CREATE TABLE IF NOT EXISTS knowledge_maps (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        VARCHAR(128) NOT NULL,
    subject     VARCHAR(64) NOT NULL,
    created_by  INTEGER REFERENCES users(id),
    created_at  TEXT DEFAULT (datetime('now', 'localtime'))
);

-- ===== 4. 知识节点 =====
-- 由模板中的 (所属章节, 知识考点) 确定性生成，不依赖 AI
CREATE TABLE IF NOT EXISTS knowledge_nodes (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id          INTEGER NOT NULL REFERENCES knowledge_maps(id),
    chapter         VARCHAR(128) NOT NULL,            -- 所属章节
    knowledge_point VARCHAR(128) NOT NULL,            -- 知识考点
    sort_order      SMALLINT DEFAULT 0,
    question_count  INTEGER DEFAULT 0,
    created_at      TEXT DEFAULT (datetime('now', 'localtime')),
    UNIQUE(map_id, chapter, knowledge_point)
);

-- ===== 5. 知识边（同章节节点互联） =====
CREATE TABLE IF NOT EXISTS knowledge_edges (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id      INTEGER NOT NULL REFERENCES knowledge_maps(id),
    source_id   INTEGER NOT NULL REFERENCES knowledge_nodes(id),
    target_id   INTEGER NOT NULL REFERENCES knowledge_nodes(id),
    UNIQUE(map_id, source_id, target_id)
);

CREATE INDEX IF NOT EXISTS idx_ke_map ON knowledge_edges(map_id, source_id);

-- ===== 6. 教师题库（9 字段模板） =====
CREATE TABLE IF NOT EXISTS question_bank_items (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id          INTEGER NOT NULL REFERENCES knowledge_maps(id),
    node_id         INTEGER NOT NULL REFERENCES knowledge_nodes(id),
    q_type          VARCHAR(20) NOT NULL CHECK (q_type IN ('single_choice', 'multi_choice', 'judge')),
    difficulty      VARCHAR(4) NOT NULL CHECK (difficulty IN ('容易', '中等', '困难')),
    stem            TEXT NOT NULL,
    stem_hash       VARCHAR(32) NOT NULL,              -- 题干 MD5（去重用）
    options_json    TEXT DEFAULT '[]',
    answer          VARCHAR(20) NOT NULL,              -- "B" / "ABD" / "正确"
    analysis        TEXT DEFAULT '',
    explanation     TEXT DEFAULT '',
    extension       TEXT DEFAULT '',
    source_tag      VARCHAR(20) DEFAULT '【教师上传】',
    source_document INTEGER,
    sort_order      SMALLINT DEFAULT 0,
    created_at      TEXT DEFAULT (datetime('now', 'localtime')),
    UNIQUE(node_id, stem_hash)
);

CREATE INDEX IF NOT EXISTS idx_qbi_node ON question_bank_items(node_id, difficulty, q_type);

-- ===== 7. 学生 AI 生成题（隔离存储，不污染教师题库） =====
CREATE TABLE IF NOT EXISTS student_ai_questions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER NOT NULL REFERENCES users(id),
    node_id         INTEGER NOT NULL REFERENCES knowledge_nodes(id),
    stem            TEXT NOT NULL,
    options_json    TEXT NOT NULL,
    answer          VARCHAR(5) NOT NULL,
    difficulty      VARCHAR(4) NOT NULL CHECK (difficulty IN ('容易', '中等', '困难')),
    analysis        TEXT DEFAULT '',
    explanation     TEXT DEFAULT '',
    extension       TEXT DEFAULT '',
    source_tag      VARCHAR(20) DEFAULT '【AI生成】',
    session_id      INTEGER,
    created_at      TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_saq_user_node ON student_ai_questions(user_id, node_id);

-- ===== 8. 答题记录（永久保留，只追加不删除） =====
CREATE TABLE IF NOT EXISTS answer_records (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER NOT NULL REFERENCES users(id),
    class_id        INTEGER REFERENCES classes(id),   -- 冗余，用于班级隔离查询
    node_id         INTEGER NOT NULL REFERENCES knowledge_nodes(id),
    question_id     INTEGER NOT NULL,
    q_type          VARCHAR(20) NOT NULL,
    difficulty      VARCHAR(4) NOT NULL,
    source_tag      VARCHAR(20) NOT NULL,              -- 【教师上传】/ 【AI生成】
    student_answer  VARCHAR(20) NOT NULL,
    is_correct      INTEGER NOT NULL,
    answer_time_ms  INTEGER,
    session_id      INTEGER,
    task_id         INTEGER REFERENCES tasks(id),       -- 所属任务（可空）
    created_at      TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_ar_user     ON answer_records(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ar_class    ON answer_records(class_id, is_correct, difficulty);
CREATE INDEX IF NOT EXISTS idx_ar_node     ON answer_records(node_id, user_id);

-- ===== 9. 学生节点状态（掌握度、难度、答题窗口） =====
CREATE TABLE IF NOT EXISTS student_node_stats (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id             INTEGER NOT NULL REFERENCES users(id),
    node_id             INTEGER NOT NULL REFERENCES knowledge_nodes(id),
    current_difficulty  SMALLINT DEFAULT 2,             -- 1=容易 2=中等 3=困难
    answer_window       TEXT DEFAULT '[]',               -- JSON: [{difficulty,isCorrect},...]
    total_answered      SMALLINT DEFAULT 0,
    total_correct       SMALLINT DEFAULT 0,
    consecutive_correct SMALLINT DEFAULT 0,
    weighted_rate       REAL DEFAULT 0.0,
    bkt_p_know          REAL DEFAULT 0.30,
    difficulty_mode     VARCHAR(4) DEFAULT NULL,
    question_queue      TEXT DEFAULT '[]',
    queue_index         INTEGER DEFAULT 0,
    mastered            INTEGER DEFAULT 0,
    mastered_at         TEXT,
    created_at          TEXT DEFAULT (datetime('now', 'localtime')),
    UNIQUE(user_id, node_id)
);

-- ===== 10. 答题会话 =====
CREATE TABLE IF NOT EXISTS node_explore_sessions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER NOT NULL REFERENCES users(id),
    node_id         INTEGER NOT NULL REFERENCES knowledge_nodes(id),
    status          VARCHAR(16) DEFAULT 'active',    -- active / completed / aborted
    current_difficulty SMALLINT DEFAULT 2,
    correct_in_row    SMALLINT DEFAULT 0,
    total_answered    SMALLINT DEFAULT 0,
    total_correct     SMALLINT DEFAULT 0,
    mastered          INTEGER DEFAULT 0,
    created_at        TEXT DEFAULT (datetime('now', 'localtime')),
    completed_at      TEXT
);

CREATE INDEX IF NOT EXISTS idx_ses_user_node ON node_explore_sessions(user_id, node_id, status);

-- ===== 11. 学生评价预聚合 =====
CREATE TABLE IF NOT EXISTS student_evaluations (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER NOT NULL REFERENCES users(id),
    class_id        INTEGER NOT NULL REFERENCES classes(id),
    map_id          INTEGER NOT NULL REFERENCES knowledge_maps(id),
    overall_accuracy    REAL DEFAULT 0.0,
    total_answered      INTEGER DEFAULT 0,
    total_correct       INTEGER DEFAULT 0,
    avg_answer_time_ms  INTEGER DEFAULT 0,
    easy_answered       INTEGER DEFAULT 0,
    easy_correct        INTEGER DEFAULT 0,
    medium_answered     INTEGER DEFAULT 0,
    medium_correct      INTEGER DEFAULT 0,
    hard_answered       INTEGER DEFAULT 0,
    hard_correct        INTEGER DEFAULT 0,
    single_accuracy     REAL DEFAULT 0.0,
    multi_accuracy      REAL DEFAULT 0.0,
    judge_accuracy      REAL DEFAULT 0.0,
    weak_nodes          TEXT DEFAULT '[]',
    strong_nodes        TEXT DEFAULT '[]',
    trend_7day          TEXT DEFAULT '[]',
    trend_30day         TEXT DEFAULT '[]',
    last_active_at      TEXT,
    last_updated_at     TEXT DEFAULT (datetime('now', 'localtime')),
    UNIQUE(user_id, map_id)
);

CREATE INDEX IF NOT EXISTS idx_eval_class ON student_evaluations(class_id, overall_accuracy DESC);

-- ===== 12. 任务 =====
CREATE TABLE IF NOT EXISTS tasks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id      INTEGER NOT NULL REFERENCES knowledge_maps(id),
    class_id    INTEGER NOT NULL REFERENCES classes(id),
    created_by  INTEGER NOT NULL REFERENCES users(id),
    title       VARCHAR(128),
    deadline    TEXT NOT NULL,
    status      VARCHAR(16) DEFAULT 'active' CHECK (status IN ('active', 'archived', 'cancelled')),
    created_at  TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_tasks_class_status ON tasks(class_id, status);

-- ===== 13. 系统设置（加密存储） =====
CREATE TABLE IF NOT EXISTS system_settings (
    key             VARCHAR(64) PRIMARY KEY,
    encrypted_value TEXT NOT NULL,
    iv              TEXT NOT NULL,
    auth_tag        TEXT NOT NULL,
    updated_at      TEXT DEFAULT (datetime('now', 'localtime'))
);
