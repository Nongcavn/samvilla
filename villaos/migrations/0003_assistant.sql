-- Trợ lý AI giọng nói: hội thoại, hành động chờ xác nhận, bản nháp (bài đăng, tin nhắn khách).
-- Mọi bảng đều có org_id; mọi truy vấn phải lọc theo org_id.

CREATE TABLE IF NOT EXISTS assistant_conversations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  messages_json TEXT NOT NULL DEFAULT '[]',   -- nguyên văn messages gửi API Claude (chỉ nối thêm, không sửa)
  turns INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_asst_conv_org_user ON assistant_conversations(org_id, user_id, updated_at);

-- Việc cần chủ villa bấm xác nhận (tiền, hủy đơn, đổi giá, đăng công khai).
CREATE TABLE IF NOT EXISTS assistant_actions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  input_json TEXT NOT NULL,
  summary TEXT NOT NULL,                      -- câu mô tả hiện trên nút xác nhận
  status TEXT NOT NULL DEFAULT 'pending',     -- pending | running | done | cancelled | failed
  result TEXT,
  reported INTEGER NOT NULL DEFAULT 0,        -- đã báo lại cho AI ở lượt sau chưa
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_asst_act_conv ON assistant_actions(org_id, conversation_id, status);

-- Bản nháp AI viết: bài đăng Facebook/Zalo/Instagram, tin nhắn trả lời khách, mô tả listing.
CREATE TABLE IF NOT EXISTS assistant_drafts (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  villa_id TEXT,
  kind TEXT NOT NULL,                         -- post | guest_reply | listing
  channel TEXT,                               -- facebook | zalo | instagram | airbnb | agoda | ...
  title TEXT,
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',       -- draft | approved | published
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_asst_drafts_org ON assistant_drafts(org_id, kind, created_at);
