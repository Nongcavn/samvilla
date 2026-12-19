-- VillaOS · bộ phận Lịch và Đặt phòng · Cloudflare D1 (SQLite)
-- Ngày luôn lưu dạng 'YYYY-MM-DD'. Khoảng ở là [check_in, check_out): đêm check_out không tính.

-- Bảng organization do 0001_auth.sql (Better Auth) tạo.
-- Mỗi villa là một trang đặt phòng riêng và một bộ lịch riêng.
CREATE TABLE IF NOT EXISTS villas (
  id           TEXT PRIMARY KEY,               -- vd 'sam-riverside'
  org_id       TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE, -- chủ villa (Better Auth organization)
  slug         TEXT NOT NULL UNIQUE,           -- đường dẫn trang khách: /v/<slug>
  name         TEXT NOT NULL,
  feed_token   TEXT NOT NULL,                  -- bí mật trong link iCal xuất ra cho Airbnb/Agoda/Booking
  timezone     TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  base_price   INTEGER NOT NULL DEFAULT 0,     -- VND / đêm
  min_nights   INTEGER NOT NULL DEFAULT 1,
  hold_hours   INTEGER NOT NULL DEFAULT 12,    -- yêu cầu đặt trực tiếp giữ ngày bao lâu khi chờ chủ xác nhận
  config       TEXT NOT NULL DEFAULT '{}',     -- JSON: ảnh, mô tả, quy định, liên hệ, phụ thu... (xem src/types.ts VillaConfig)
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- Giá theo ngày (Tết, lễ, cuối tuần). Không có dòng → dùng base_price.
CREATE TABLE IF NOT EXISTS prices (
  villa_id TEXT NOT NULL REFERENCES villas(id) ON DELETE CASCADE,
  date     TEXT NOT NULL,
  price    INTEGER NOT NULL,
  PRIMARY KEY (villa_id, date)
);

-- Kênh bán: mỗi bài đăng Airbnb / Agoda / Booking.com / Vrbo... có một link iCal để NHẬP.
-- Link XUẤT cho kênh đó là /ical/<villa_id>/<feed_token>/for-<channel id>.ics
CREATE TABLE IF NOT EXISTS channels (
  id            TEXT PRIMARY KEY,              -- vd 'airbnb', 'agoda-44928810'
  villa_id      TEXT NOT NULL REFERENCES villas(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,                 -- airbnb | agoda | booking | vrbo | google | other
  label         TEXT NOT NULL,
  import_url    TEXT,                          -- link .ics của kênh (để trống nếu chỉ xuất)
  last_sync_at  TEXT,
  last_status   TEXT,                          -- 'ok' | thông báo lỗi
  last_count    INTEGER
);
CREATE INDEX IF NOT EXISTS villas_org ON villas(org_id);
CREATE INDEX IF NOT EXISTS channels_villa ON channels(villa_id);

-- Mọi thứ chiếm lịch: đặt từ kênh (nhập iCal), đặt trực tiếp, chặn tay.
CREATE TABLE IF NOT EXISTS bookings (
  id          TEXT PRIMARY KEY,                -- iCal: '<channel>:<uid>'; trực tiếp: 'SV-XXXX'
  villa_id    TEXT NOT NULL REFERENCES villas(id) ON DELETE CASCADE,
  source      TEXT NOT NULL,                   -- channel id | 'direct' | 'block'
  status      TEXT NOT NULL,                   -- confirmed | pending | cancelled | declined
  check_in    TEXT NOT NULL,
  check_out   TEXT NOT NULL,
  hold_until  TEXT,                            -- chỉ với pending: hết hạn thì không còn giữ ngày
  guest_name  TEXT,
  guest_phone TEXT,
  adults      INTEGER,
  children    INTEGER,
  total       INTEGER,                         -- VND tạm tính
  note        TEXT,
  ical_uid    TEXT,                            -- UID gốc từ kênh (không bao giờ xuất ra ngoài)
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  CHECK (check_out > check_in)
);
CREATE INDEX IF NOT EXISTS bookings_villa_dates ON bookings(villa_id, check_out, check_in);

-- Trùng lịch phát hiện khi đồng bộ (vd Airbnb và Agoda cùng nhận một đêm) để báo chủ villa.
CREATE TABLE IF NOT EXISTS conflicts (
  villa_id    TEXT NOT NULL,
  booking_a   TEXT NOT NULL,
  booking_b   TEXT NOT NULL,
  first_night TEXT NOT NULL,
  detected_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  resolved    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (villa_id, booking_a, booking_b)
);
