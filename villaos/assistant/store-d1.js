// Lớp truy cập dữ liệu cho trợ lý. MỌI câu SQL của trợ lý nằm trong file này.
// Lược đồ theo villaos/migrations/0002_booking.sql (luồng lịch-đặt phòng):
//   villas(id, org_id, slug, name, feed_token, timezone, base_price, min_nights, hold_hours, config JSON)
//   prices(villa_id, date, price)                       -- giá riêng từng ngày, PK (villa_id, date)
//   bookings(id, villa_id, source, status, check_in, check_out, hold_until, guest_name, guest_phone,
//            adults, children, total, note, ical_uid, created_at, updated_at)
//   source: mã kênh ('airbnb', 'agoda-…') | 'direct' | 'block';  status: confirmed | pending | cancelled | declined
//   Khóa lịch = source 'block', status 'confirmed'. pending chỉ chiếm lịch khi hold_until còn hạn.
// GHI đặt phòng / khóa lịch đi qua createBooking + findClashes của villaos/booking (kiểm tra trùng nguyên tử),
// truyền vào qua tham số `booking` (xem route.js): createBooking(db, row snake_case có id) → boolean. Không có thì dùng bản dự phòng bên dưới (chỉ cho kiểm thử).
//
// Hàm trả dữ liệu đã chuẩn hóa cho tools.js:
//   villa:   { id, name, base_price, weekend_price, min_nights, max_guests, description }
//   booking: { id, villa_id, villa_name, source, guest_name, guest_phone, check_in, check_out, guests, adults, children,
//              total_amount, net_amount, status (pending|confirmed|cancelled|blocked), notes }
// Mọi hàm nhận orgId và lọc theo orgId.

export const STATUS = { PENDING: 'pending', CONFIRMED: 'confirmed', CANCELLED: 'cancelled', BLOCKED: 'blocked' };

const uid = (p) => p + '_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

function normVilla(r) {
  if (!r) return null;
  const c = parse(r.config);
  return {
    id: r.id, name: r.name, base_price: r.base_price, min_nights: r.min_nights,
    weekend_price: c.weekendPrice ?? null,
    max_guests: c.maxGuests ?? null,
    description: (c.lead && (c.lead.vi || c.lead.en)) || '',
  };
}
function normBooking(r) {
  if (!r) return null;
  return {
    id: r.id, villa_id: r.villa_id, villa_name: r.villa_name, source: r.source,
    guest_name: r.guest_name, guest_phone: r.guest_phone, check_in: r.check_in, check_out: r.check_out,
    adults: r.adults, children: r.children,
    guests: (r.adults || r.children) ? (r.adults || 0) + (r.children || 0) : null,
    total_amount: r.total, net_amount: null,
    status: r.source === 'block' && r.status === 'confirmed' ? STATUS.BLOCKED : r.status,
    notes: r.note || '',
  };
}
// Đơn đang chiếm lịch: confirmed, hoặc pending còn hạn giữ chỗ.
const ACTIVE = `(b.status = 'confirmed' OR (b.status = 'pending' AND (b.hold_until IS NULL OR b.hold_until > ?)))`;
const BK_COLS = `b.id, b.villa_id, v.name AS villa_name, b.source, b.status, b.check_in, b.check_out, b.hold_until,
                 b.guest_name, b.guest_phone, b.adults, b.children, b.total, b.note`;

export function d1Store(db, booking = null) {
  const all = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results || [];
  const first = (sql, ...args) => db.prepare(sql).bind(...args).first();
  const run = (sql, ...args) => db.prepare(sql).bind(...args).run();
  const nowIso = () => new Date().toISOString();
  const ownVilla = (orgId, villaId) => first('SELECT id FROM villas WHERE org_id = ? AND id = ?', orgId, villaId);

  return {
    /* ---------- villa & giá ---------- */
    listVillas: async (orgId) =>
      (await all('SELECT id, name, base_price, min_nights, config FROM villas WHERE org_id = ? ORDER BY name', orgId)).map(normVilla),

    /** Giá riêng từng ngày trong [from, to) dưới dạng khoảng một ngày. */
    listSpecialPrices: async (orgId, villaId, from, to) =>
      (await all(`SELECT p.date, p.price FROM prices p JOIN villas v ON v.id = p.villa_id
                  WHERE v.org_id = ? AND p.villa_id = ? AND p.date >= ? AND p.date < ? ORDER BY p.date`, orgId, villaId, from, to))
        .map((p) => ({ date_from: p.date, date_to: p.date, price: p.price, label: 'riêng' })),

    updateBasePrice: async (orgId, villaId, field, price) => {
      if (field === 'base_price') return run('UPDATE villas SET base_price = ? WHERE org_id = ? AND id = ?', price, orgId, villaId);
      if (field === 'weekend_price') return run(`UPDATE villas SET config = json_set(COALESCE(config, '{}'), '$.weekendPrice', ?) WHERE org_id = ? AND id = ?`, price, orgId, villaId);
      throw new Error('bad field');
    },

    /** Đặt giá riêng cho mọi ngày từ `from` tới hết `to` (bao gồm). */
    addSpecialPrice: async (orgId, villaId, from, to, price) => {
      if (!(await ownVilla(orgId, villaId))) throw new Error('Không tìm thấy villa');
      const stmts = [];
      for (let d = from; d <= to; d = addDays(d, 1)) {
        stmts.push(db.prepare('INSERT INTO prices (villa_id, date, price) VALUES (?, ?, ?) ON CONFLICT(villa_id, date) DO UPDATE SET price = excluded.price').bind(villaId, d, price));
      }
      if (stmts.length) await db.batch(stmts);
      return stmts.length;
    },

    /* ---------- đặt phòng ---------- */
    listBookings: async (orgId, { villaId, from, to, status } = {}) => {
      const where = ['v.org_id = ?'], args = [orgId];
      if (villaId) { where.push('b.villa_id = ?'); args.push(villaId); }
      if (from) { where.push('b.check_out > ?'); args.push(from); }
      if (to) { where.push('b.check_in < ?'); args.push(to); }
      if (status === STATUS.BLOCKED) where.push(`b.source = 'block' AND b.status = 'confirmed'`);
      else if (status) { where.push(`b.status = ? AND b.source != 'block'`); args.push(status); }
      else where.push(`b.status != 'declined'`);
      return (await all(`SELECT ${BK_COLS} FROM bookings b JOIN villas v ON v.id = b.villa_id
                         WHERE ${where.join(' AND ')} ORDER BY b.check_in LIMIT 200`, ...args)).map(normBooking);
    },

    getBooking: async (orgId, bookingId) =>
      normBooking(await first(`SELECT ${BK_COLS} FROM bookings b JOIN villas v ON v.id = b.villa_id WHERE v.org_id = ? AND b.id = ?`, orgId, bookingId)),

    /** Đơn đang chiếm lịch giao với [from, to). */
    overlapping: async (orgId, villaId, from, to, exceptId) => {
      if (!(await ownVilla(orgId, villaId))) return [];
      if (booking) {
        return ((await booking.findClashes(db, villaId, from, to, exceptId || '')) || []).map(normBooking);
      }
      return (await all(`SELECT ${BK_COLS} FROM bookings b JOIN villas v ON v.id = b.villa_id
                         WHERE v.org_id = ? AND b.villa_id = ? AND ${ACTIVE} AND b.check_in < ? AND b.check_out > ? AND b.id != ?`,
        orgId, villaId, nowIso(), to, from, exceptId || '')).map(normBooking);
    },

    /** Tạo đơn hoặc khóa lịch (status 'blocked'). Trả mã đơn, hoặc null nếu trùng lịch. */
    createBooking: async (orgId, b) => {
      if (!(await ownVilla(orgId, b.villa_id))) throw new Error('Không tìm thấy villa');
      const isBlock = b.status === STATUS.BLOCKED;
      const v = await first('SELECT slug FROM villas WHERE id = ?', b.villa_id);
      const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 5).toUpperCase();
      const row = {
        id: isBlock ? 'BLOCK-' + rand : String((v && v.slug) || 'VIL').replace(/[^a-z0-9]/gi, '').slice(0, 3).toUpperCase() + '-' + rand,
        villa_id: b.villa_id, source: isBlock ? 'block' : (b.source || 'direct'), status: isBlock ? 'confirmed' : (b.status || 'pending'),
        check_in: b.check_in, check_out: b.check_out, hold_until: null, // đơn chủ tự nhập: giữ tới khi chủ hủy
        guest_name: b.guest_name || '', guest_phone: b.guest_phone || '',
        adults: b.adults ?? b.guests ?? null, children: b.children ?? 0, total: b.total_amount ?? null, note: b.notes || '',
      };
      if (booking) return (await booking.createBooking(db, row)) ? row.id : null;
      // Bản dự phòng (kiểm thử): kiểm tra trùng + chèn trong một câu lệnh.
      const id = row.id;
      const res = await run(`INSERT INTO bookings (id, villa_id, source, status, check_in, check_out, hold_until, guest_name, guest_phone, adults, children, total, note, created_at, updated_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now')
        WHERE NOT EXISTS (SELECT 1 FROM bookings b WHERE b.villa_id = ? AND ${ACTIVE} AND b.check_in < ? AND b.check_out > ?)`,
        id, row.villa_id, row.source, row.status, row.check_in, row.check_out, row.hold_until, row.guest_name, row.guest_phone,
        row.adults, row.children, row.total, row.note, row.villa_id, nowIso(), row.check_out, row.check_in);
      return res.meta && res.meta.changes ? id : null;
    },

    updateBooking: async (orgId, bookingId, patch) => {
      const map = { status: 'status', notes: 'note', guest_name: 'guest_name', guest_phone: 'guest_phone', total_amount: 'total' };
      const p = { ...patch };
      if (p.status === STATUS.BLOCKED) delete p.status;
      const keys = Object.keys(p).filter((k) => map[k]);
      if (p.status === STATUS.CONFIRMED) keys.push('hold_until');
      if (!keys.length) return;
      const vals = keys.map((k) => (k === 'hold_until' ? null : p[k]));
      await run(`UPDATE bookings SET ${keys.map((k) => (map[k] || k) + ' = ?').join(', ')}, updated_at = datetime('now')
                 WHERE id = ? AND villa_id IN (SELECT id FROM villas WHERE org_id = ?)`, ...vals, bookingId, orgId);
    },

    /* ---------- bản nháp ---------- */
    saveDraft: async (orgId, d) => {
      const id = uid('dr');
      await run('INSERT INTO assistant_drafts (id, org_id, villa_id, kind, channel, title, content) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, orgId, d.villa_id || null, d.kind, d.channel || null, d.title || null, d.content);
      return id;
    },
    listDrafts: (orgId, kind) =>
      all('SELECT id, kind, channel, title, content, status, created_at FROM assistant_drafts WHERE org_id = ? AND (? IS NULL OR kind = ?) ORDER BY created_at DESC LIMIT 20', orgId, kind || null, kind || null),

    /* ---------- hội thoại ---------- */
    getConversation: (orgId, userId, id) =>
      first('SELECT id, messages_json, turns FROM assistant_conversations WHERE org_id = ? AND user_id = ? AND id = ?', orgId, userId, id),
    createConversation: async (orgId, userId) => {
      const id = uid('cv');
      await run('INSERT INTO assistant_conversations (id, org_id, user_id) VALUES (?, ?, ?)', id, orgId, userId);
      return id;
    },
    saveConversation: (orgId, id, messages, turns) =>
      run(`UPDATE assistant_conversations SET messages_json = ?, turns = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?`,
        JSON.stringify(messages), turns, orgId, id),

    /* ---------- hành động chờ xác nhận ---------- */
    createAction: async (orgId, a) => {
      const id = uid('ac');
      await run('INSERT INTO assistant_actions (id, org_id, conversation_id, user_id, tool, input_json, summary) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, orgId, a.conversation_id, a.user_id, a.tool, JSON.stringify(a.input), a.summary);
      return id;
    },
    getAction: (orgId, id) =>
      first('SELECT * FROM assistant_actions WHERE org_id = ? AND id = ?', orgId, id),
    /** Giành quyền chạy một hành động đang chờ (chống bấm hai lần). Trả về true nếu giành được. */
    claimAction: async (orgId, id, userId) => {
      const r = await run(`UPDATE assistant_actions SET status = 'running' WHERE org_id = ? AND id = ? AND user_id = ? AND status = 'pending'`, orgId, id, userId);
      return !!(r.meta && r.meta.changes);
    },
    finishAction: (orgId, id, status, result) =>
      run(`UPDATE assistant_actions SET status = ?, result = ?, decided_at = datetime('now') WHERE org_id = ? AND id = ?`,
        status, result || null, orgId, id),
    /** Hành động đã quyết (bấm xác nhận/hủy) mà AI chưa được báo; đánh dấu đã báo. */
    takeUnreported: async (orgId, conversationId) => {
      const rows = await all(`SELECT id, summary, status, result FROM assistant_actions
                              WHERE org_id = ? AND conversation_id = ? AND status NOT IN ('pending','running') AND reported = 0`, orgId, conversationId);
      if (rows.length) await run(`UPDATE assistant_actions SET reported = 1 WHERE org_id = ? AND conversation_id = ? AND status NOT IN ('pending','running')`, orgId, conversationId);
      return rows;
    },
  };
}
