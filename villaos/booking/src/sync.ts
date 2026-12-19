// Nhập lịch iCal từ Airbnb / Agoda / Booking.com / Vrbo... vào bảng bookings, phát hiện trùng lịch.
//
// Quy tắc (học từ RentTools.io calendar-sync.ts):
// - Feed của kênh là "sự thật" cho kênh đó: sự kiện biến mất = khách hủy → đánh dấu cancelled.
// - Feed lỗi / dở dang / sai định dạng → GIỮ NGUYÊN dữ liệu cũ, chỉ ghi lỗi. Không bao giờ mở lại đêm vì lỗi mạng.
// - Sự kiện có UID bắt đầu bằng "villaos-" là do chính mình xuất ra rồi bị kênh khác phản chiếu lại → bỏ qua để tránh vòng lặp.
// - Không hủy những đặt phòng đã qua (kênh thường xóa quá khứ khỏi feed).
import { parseICal, type ICalEvent } from "./ical";
import { findConflicts, todayIn } from "./availability";
import type { BookingRow, ChannelRow, D1Like, VillaRow } from "./types";

export const OWN_UID_PREFIX = "villaos-";
const FETCH_TIMEOUT_MS = 15000;
const MAX_FEED_BYTES = 2_000_000;

export type SyncResult = {
  channel: string;
  ok: boolean;
  error?: string;
  added: number;
  updated: number;
  cancelled: number;
};

export type ConflictReport = { villaId: string; villaName: string; a: string; b: string; firstNight: string };

export async function fetchFeed(url: string, fetcher: typeof fetch = fetch): Promise<string> {
  if (!/^https:\/\//i.test(url)) throw new Error("Link iCal phải bắt đầu bằng https://");
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetcher(url, {
      signal: ctrl.signal,
      headers: { "User-Agent": "VillaOS-CalendarSync/1.0", Accept: "text/calendar,*/*" },
      redirect: "follow",
    });
    if (!res.ok) throw new Error(`Kênh trả lỗi HTTP ${res.status}`);
    const text = await res.text();
    if (text.length > MAX_FEED_BYTES) throw new Error("Feed quá lớn");
    return text;
  } finally {
    clearTimeout(t);
  }
}

/** Đồng bộ một kênh. Trả về số thay đổi; không ném lỗi (lỗi ghi vào channels.last_status). */
export async function syncChannel(db: D1Like, villa: VillaRow, ch: ChannelRow, opts: { fetcher?: typeof fetch; now?: Date } = {}): Promise<SyncResult> {
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const result: SyncResult = { channel: ch.id, ok: false, added: 0, updated: 0, cancelled: 0 };
  if (!ch.import_url) return { ...result, ok: true };

  let events: ICalEvent[];
  try {
    events = parseICal(await fetchFeed(ch.import_url, opts.fetcher)).filter((e) => !e.uid.startsWith(OWN_UID_PREFIX));
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
    await db.prepare("UPDATE channels SET last_sync_at=?, last_status=? WHERE id=? AND villa_id=?")
      .bind(nowIso, "Lỗi: " + result.error.slice(0, 300), ch.id, villa.id).run();
    return result;
  }

  const today = todayIn(villa.timezone, now);
  const existing = (await db.prepare("SELECT * FROM bookings WHERE villa_id=? AND source=?").bind(villa.id, ch.id).all<BookingRow>()).results;
  const byId = new Map(existing.map((b) => [b.id, b]));
  const seen = new Set<string>();
  const stmts = [];

  for (const e of events) {
    const id = `${ch.id}:${e.uid}`.slice(0, 300);
    seen.add(id);
    const old = byId.get(id);
    const note = e.summary.slice(0, 200) || null;
    if (!old) {
      stmts.push(db.prepare(
        "INSERT INTO bookings (id, villa_id, source, status, check_in, check_out, note, ical_uid, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      ).bind(id, villa.id, ch.id, "confirmed", e.startDate, e.endDate, note, e.uid, nowIso, nowIso));
      result.added++;
    } else if (old.check_in !== e.startDate || old.check_out !== e.endDate || old.status !== "confirmed" || old.note !== note) {
      stmts.push(db.prepare("UPDATE bookings SET status='confirmed', check_in=?, check_out=?, note=?, updated_at=? WHERE id=? AND villa_id=?")
        .bind(e.startDate, e.endDate, note, nowIso, id, villa.id));
      result.updated++;
    }
  }
  for (const old of existing) {
    if (!seen.has(old.id) && old.status === "confirmed" && old.check_out >= today) {
      stmts.push(db.prepare("UPDATE bookings SET status='cancelled', updated_at=? WHERE id=? AND villa_id=?").bind(nowIso, old.id, villa.id));
      result.cancelled++;
    }
  }
  stmts.push(db.prepare("UPDATE channels SET last_sync_at=?, last_status='ok', last_count=? WHERE id=? AND villa_id=?").bind(nowIso, events.length, ch.id, villa.id));
  // D1 batch = một giao dịch: hoặc ghi hết, hoặc không ghi gì.
  for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90));
  result.ok = true;
  return result;
}

/** Ghi các cặp trùng lịch mới vào bảng conflicts, trả về những cặp MỚI phát hiện để báo chủ villa. */
export async function detectConflicts(db: D1Like, villa: VillaRow, now = new Date()): Promise<ConflictReport[]> {
  const today = todayIn(villa.timezone, now);
  const rows = (await db.prepare("SELECT id, source, status, check_in, check_out, hold_until FROM bookings WHERE villa_id=? AND check_out>? AND status IN ('confirmed','pending')")
    .bind(villa.id, today).all<BookingRow>()).results;
  const fresh: ConflictReport[] = [];
  for (const c of findConflicts(rows, now.toISOString())) {
    const [a, b] = [c.a.id, c.b.id].sort();
    const r = await db.prepare("INSERT OR IGNORE INTO conflicts (villa_id, booking_a, booking_b, first_night) VALUES (?,?,?,?)").bind(villa.id, a, b, c.firstNight).run();
    if (r.meta.changes) fresh.push({ villaId: villa.id, villaName: villa.name, a, b, firstNight: c.firstNight });
  }
  return fresh;
}

export async function syncVilla(db: D1Like, villa: VillaRow, opts: { fetcher?: typeof fetch; now?: Date } = {}) {
  const channels = (await db.prepare("SELECT * FROM channels WHERE villa_id=? AND import_url IS NOT NULL AND import_url<>''").bind(villa.id).all<ChannelRow>()).results;
  const results: SyncResult[] = [];
  for (const ch of channels) results.push(await syncChannel(db, villa, ch, opts));
  const conflicts = await detectConflicts(db, villa, opts.now);
  return { villaId: villa.id, results, conflicts };
}

/**
 * Cron gọi hàm này (vd mỗi 15 phút). Mỗi lần chỉ đồng bộ tối đa `maxChannels` kênh lâu chưa cập nhật nhất,
 * vì Workers giới hạn số lần fetch mỗi lần chạy (gói miễn phí 50). Nhiều villa thì các kênh tự xoay vòng.
 * Trả về trùng lịch mới để luồng thông báo / trợ lý AI báo chủ villa.
 */
export async function scheduledSync(env: { DB: D1Like }, opts: { fetcher?: typeof fetch; now?: Date; maxChannels?: number } = {}) {
  const max = opts.maxChannels ?? 40;
  const due = (await env.DB.prepare(
    "SELECT * FROM channels WHERE import_url IS NOT NULL AND import_url<>'' ORDER BY COALESCE(last_sync_at,'') ASC LIMIT ?",
  ).bind(max).all<ChannelRow>()).results;
  const byVilla = new Map<string, ChannelRow[]>();
  for (const ch of due) byVilla.set(ch.villa_id, [...(byVilla.get(ch.villa_id) ?? []), ch]);
  const out = [];
  for (const [villaId, chans] of byVilla) {
    const villa = await env.DB.prepare("SELECT * FROM villas WHERE id=?").bind(villaId).first<VillaRow>();
    if (!villa) continue;
    const results: SyncResult[] = [];
    for (const ch of chans) results.push(await syncChannel(env.DB, villa, ch, opts));
    out.push({ villaId, results, conflicts: await detectConflicts(env.DB, villa, opts.now) });
  }
  return out;
}
