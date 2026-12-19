// Hàm ghi đặt phòng dùng chung cho API, trợ lý AI và mọi luồng khác.
// LUÔN ghi qua đây để giữ quy tắc chống trùng lịch.
import type { BookingRow, D1Like } from "./types";

const COLS = ["id", "villa_id", "source", "status", "check_in", "check_out", "hold_until", "guest_name", "guest_phone", "adults", "children", "total", "note", "ical_uid"] as const;
export type NewBooking = Partial<Omit<BookingRow, "created_at" | "updated_at">> & Pick<BookingRow, "id" | "villa_id" | "source" | "status" | "check_in" | "check_out">;

/**
 * Chèn đặt phòng chỉ khi không đêm nào đang bị chiếm (confirmed, hoặc pending còn hạn giữ).
 * Một câu SQL nên nguyên tử trên D1: hai người đặt cùng lúc thì chỉ một người được.
 * force = true: vẫn ghi dù trùng (chủ villa cố ý, vd ghi nhận đơn kênh về muộn).
 * Trả về false nếu trùng lịch.
 */
export async function createBooking(db: D1Like, b: NewBooking, opts: { force?: boolean; now?: Date } = {}): Promise<boolean> {
  const nowIso = (opts.now ?? new Date()).toISOString();
  const vals = COLS.map((k) => b[k] ?? null);
  const sql = `INSERT INTO bookings (${COLS.join(",")}) SELECT ${COLS.map(() => "?").join(",")}` +
    (opts.force ? "" : " WHERE NOT EXISTS (SELECT 1 FROM bookings WHERE villa_id=? AND check_in<? AND check_out>? AND (status='confirmed' OR (status='pending' AND (hold_until IS NULL OR hold_until>?))))");
  const stmt = db.prepare(sql).bind(...vals, ...(opts.force ? [] : [b.villa_id, b.check_out, b.check_in, nowIso]));
  return (await stmt.run()).meta.changes === 1;
}

/** Đặt phòng khác đang chiếm lịch trong khoảng [checkIn, checkOut). */
export async function findClashes(db: D1Like, villaId: string, checkIn: string, checkOut: string, exceptId = "", now = new Date()) {
  return (await db.prepare(
    "SELECT * FROM bookings WHERE villa_id=? AND id<>? AND check_in<? AND check_out>? AND (status='confirmed' OR (status='pending' AND (hold_until IS NULL OR hold_until>?))) ORDER BY check_in",
  ).bind(villaId, exceptId, checkOut, checkIn, now.toISOString()).all<BookingRow>()).results;
}
