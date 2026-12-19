// Lớp truy cập dữ liệu cho trợ lý. MỌI câu SQL của trợ lý nằm trong file này,
// nên khi luồng lịch-đặt phòng chốt lược đồ bảng villas/bookings, chỉ cần sửa ở đây.
// Mọi hàm đều nhận orgId và lọc theo orgId.
//
// Lược đồ đang giả định (đổi tên cột ở COL nếu khác):
//   villas(id, org_id, name, base_price, weekend_price, min_nights, max_guests, description)
//   villa_prices(id, villa_id, date_from, date_to, price, label)      -- giá dịp đặc biệt
//   bookings(id, villa_id, source, guest_name, guest_phone, check_in, check_out, guests,
//            total_amount, net_amount, status, notes, created_at, updated_at)
//   status: pending | confirmed | cancelled | blocked

export const STATUS = { PENDING: 'pending', CONFIRMED: 'confirmed', CANCELLED: 'cancelled', BLOCKED: 'blocked' };

const uid = (p) => p + '_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);

export function d1Store(db) {
  const all = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results || [];
  const first = (sql, ...args) => db.prepare(sql).bind(...args).first();
  const run = (sql, ...args) => db.prepare(sql).bind(...args).run();

  return {
    /* ---------- villa & giá ---------- */
    listVillas: (orgId) =>
      all('SELECT id, name, base_price, weekend_price, min_nights, max_guests, description FROM villas WHERE org_id = ? ORDER BY name', orgId),

    getVilla: (orgId, villaId) =>
      first('SELECT id, name, base_price, weekend_price, min_nights, max_guests, description FROM villas WHERE org_id = ? AND id = ?', orgId, villaId),

    listSpecialPrices: (orgId, villaId, from, to) =>
      all(`SELECT p.id, p.date_from, p.date_to, p.price, p.label FROM villa_prices p JOIN villas v ON v.id = p.villa_id
           WHERE v.org_id = ? AND p.villa_id = ? AND p.date_to >= ? AND p.date_from <= ? ORDER BY p.date_from`, orgId, villaId, from, to),

    updateBasePrice: async (orgId, villaId, field, price) => {
      if (!['base_price', 'weekend_price'].includes(field)) throw new Error('bad field');
      await run(`UPDATE villas SET ${field} = ? WHERE org_id = ? AND id = ?`, price, orgId, villaId);
    },

    addSpecialPrice: async (orgId, villaId, from, to, price, label) => {
      const v = await first('SELECT id FROM villas WHERE org_id = ? AND id = ?', orgId, villaId);
      if (!v) throw new Error('Không tìm thấy villa');
      const id = uid('vp');
      await run('INSERT INTO villa_prices (id, villa_id, date_from, date_to, price, label) VALUES (?, ?, ?, ?, ?, ?)', id, villaId, from, to, price, label || '');
      return id;
    },

    /* ---------- đặt phòng ---------- */
    listBookings: (orgId, { villaId, from, to, status } = {}) => {
      const where = ['v.org_id = ?'], args = [orgId];
      if (villaId) { where.push('b.villa_id = ?'); args.push(villaId); }
      if (from) { where.push('b.check_out > ?'); args.push(from); }
      if (to) { where.push('b.check_in < ?'); args.push(to); }
      if (status) { where.push('b.status = ?'); args.push(status); }
      return all(`SELECT b.id, b.villa_id, v.name AS villa_name, b.source, b.guest_name, b.guest_phone, b.check_in, b.check_out,
                         b.guests, b.total_amount, b.net_amount, b.status, b.notes
                  FROM bookings b JOIN villas v ON v.id = b.villa_id
                  WHERE ${where.join(' AND ')} ORDER BY b.check_in LIMIT 200`, ...args);
    },

    getBooking: (orgId, bookingId) =>
      first(`SELECT b.* FROM bookings b JOIN villas v ON v.id = b.villa_id WHERE v.org_id = ? AND b.id = ?`, orgId, bookingId),

    /** Đơn còn hiệu lực (kể cả khóa lịch) giao với [from, to). */
    overlapping: (orgId, villaId, from, to, exceptId) =>
      all(`SELECT b.id, b.source, b.guest_name, b.check_in, b.check_out, b.status FROM bookings b JOIN villas v ON v.id = b.villa_id
           WHERE v.org_id = ? AND b.villa_id = ? AND b.status != 'cancelled' AND b.check_in < ? AND b.check_out > ? AND b.id != ?`,
        orgId, villaId, to, from, exceptId || ''),

    createBooking: async (orgId, b) => {
      const v = await first('SELECT id FROM villas WHERE org_id = ? AND id = ?', orgId, b.villa_id);
      if (!v) throw new Error('Không tìm thấy villa');
      const id = uid('bk');
      await run(`INSERT INTO bookings (id, villa_id, source, guest_name, guest_phone, check_in, check_out, guests, total_amount, net_amount, status, notes, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
        id, b.villa_id, b.source || 'direct', b.guest_name || '', b.guest_phone || '', b.check_in, b.check_out,
        b.guests || null, b.total_amount ?? null, b.net_amount ?? null, b.status || STATUS.PENDING, b.notes || '');
      return id;
    },

    updateBooking: async (orgId, bookingId, patch) => {
      const allowed = ['status', 'notes', 'guest_name', 'guest_phone', 'guests', 'total_amount', 'net_amount', 'check_in', 'check_out'];
      const keys = Object.keys(patch).filter((k) => allowed.includes(k));
      if (!keys.length) return;
      await run(`UPDATE bookings SET ${keys.map((k) => k + ' = ?').join(', ')}, updated_at = datetime('now')
                 WHERE id = ? AND villa_id IN (SELECT id FROM villas WHERE org_id = ?)`,
        ...keys.map((k) => patch[k]), bookingId, orgId);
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
