// Xuất lịch iCal cho từng kênh: kênh X nhận mọi đêm đã kín từ các nguồn KHÁC X
// (đặt trực tiếp, chặn tay, kênh khác, yêu cầu đang giữ chỗ), để Airbnb/Agoda/Booking tự chặn ngày.
//
// Học từ RentTools.io feed.ts: link feed là "ai có link là đọc được", nên chỉ xuất khoảng ngày,
// KHÔNG xuất tên khách, số điện thoại hay UID gốc. UID là băm ổn định, có tiền tố "villaos-"
// để khi kênh khác phản chiếu lại, bộ nhập (sync.ts) nhận ra và bỏ qua.
import { generateICal, type ICalEvent } from "./ical";
import { isBlocking, mergeRanges, todayIn } from "./availability";
import { OWN_UID_PREFIX } from "./sync";
import type { BookingRow, D1Like, VillaRow } from "./types";

async function opaqueUid(...parts: string[]): Promise<string> {
  const data = new TextEncoder().encode(parts.join("\u001f"));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return OWN_UID_PREFIX + [...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function exportUrl(base: string, villa: Pick<VillaRow, "id" | "feed_token">, channelId: string): string {
  return `${base.replace(/\/$/, "")}/ical/${encodeURIComponent(villa.id)}/${villa.feed_token}/for-${encodeURIComponent(channelId)}.ics`;
}

/** Các khoảng ngày đang kín của villa (đã gộp). `exceptSource` = bỏ qua đặt phòng đến từ kênh đó. */
export async function blockedRanges(db: D1Like, villa: VillaRow, opts: { exceptSource?: string; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const today = todayIn(villa.timezone, now);
  const rows = (await db.prepare(
    "SELECT id, source, status, check_in, check_out, hold_until FROM bookings WHERE villa_id=? AND check_out>? AND status IN ('confirmed','pending') ORDER BY check_in",
  ).bind(villa.id, today).all<BookingRow>()).results;
  return mergeRanges(
    rows.filter((r) => isBlocking(r, now.toISOString()) && r.source !== opts.exceptSource).map((r) => ({ start: r.check_in, end: r.check_out })),
  );
}

export async function buildFeed(db: D1Like, villa: VillaRow, forChannel: string, now = new Date()): Promise<string> {
  const ranges = await blockedRanges(db, villa, { exceptSource: forChannel, now });
  const events: ICalEvent[] = [];
  for (const r of ranges) {
    events.push({ uid: await opaqueUid(villa.id, forChannel, r.start, r.end), summary: "Not available", startDate: r.start, endDate: r.end });
  }
  return generateICal(events, villa.name);
}
