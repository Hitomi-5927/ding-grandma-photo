-- 在 Cloudflare D1 控制台 (memorial-db -> Console) 中粘贴并执行以下 SQL 语句：

CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  author TEXT NOT NULL,
  year_label TEXT DEFAULT '',
  year_num INTEGER,
  story TEXT DEFAULT '',
  display_key TEXT DEFAULT '',
  original_key TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL,
  author TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comments_memory_id ON comments(memory_id);
