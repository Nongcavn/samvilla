// Lõi lịch: tính đêm đã kín, kiểm tra trùng, gộp khoảng, báo giá.
// Thuần TypeScript, không phụ thuộc gì, chạy được trên Workers và trình duyệt.
import { addDays } from "./ical";

export type Range = { start: string; end: string }; // [start, end) theo ngày YYYY-MM-DD

export type Occupant = {
  id: string;
  source: string;
  status: string;
  check_in: string;
  check_out: string;
  hold_until?: string | null;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function isDate(s: unknown): s is string {
  if (typeof s !== "string" || !DAY.test(s)) return false;
  const d = new Date(s + "T12:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function nights(checkIn: string, checkOut: string): number {
  return Math.round((Date.parse(checkOut + "T12:00:00Z") - Date.parse(checkIn + "T12:00:00Z")) / 864e5);
}

/** Hai khoảng [a.start,a.end) và [b.start,b.end) có chung ít nhất một đêm. Ngày trả phòng = ngày nhận phòng không tính là trùng. */
export function overlaps(a: Range, b: Range): boolean {
  return a.start < b.end && b.start < a.end;
}

/** Một booking có đang chiếm lịch không (pending chỉ chiếm khi còn hạn giữ). */
export function isBlocking(o: Occupant, nowIso: string = new Date().toISOString()): boolean {
  if (o.status === "confirmed") return true;
  if (o.status === "pending") return !o.hold_until || o.hold_until > nowIso;
  return false;
}

/** Gộp các khoảng chồng hoặc nối nhau thành ít khoảng nhất (cho trang khách và feed xuất). */
export function mergeRanges(ranges: Range[]): Range[] {
  const sorted = ranges.filter((r) => r.end > r.start).map((r) => ({ ...r })).sort((a, b) => a.start.localeCompare(b.start));
  const out: Range[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) {
      if (r.end > last.end) last.end = r.end;
    } else out.push(r);
  }
  return out;
}

/** Tìm các cặp booking đang chiếm lịch mà trùng đêm nhau (vd Airbnb và Agoda cùng nhận khách). */
export function findConflicts(list: Occupant[], nowIso?: string): { a: Occupant; b: Occupant; firstNight: string }[] {
  const active = list.filter((o) => isBlocking(o, nowIso)).sort((x, y) => x.check_in.localeCompare(y.check_in));
  const out: { a: Occupant; b: Occupant; firstNight: string }[] = [];
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length && active[j].check_in < active[i].check_out; j++) {
      const a = active[i], b = active[j];
      if (overlaps({ start: a.check_in, end: a.check_out }, { start: b.check_in, end: b.check_out })) {
        out.push({ a, b, firstNight: a.check_in > b.check_in ? a.check_in : b.check_in });
      }
    }
  }
  return out;
}

export type PriceRules = {
  basePrice: number;
  prices?: Record<string, number>;
  weekendPrice?: number; // giá đêm thứ Sáu và thứ Bảy (nếu có). Giá theo ngày trong prices luôn ưu tiên hơn.
  standardAdults?: number;
  standardChildren?: number;
  extraGuestFee?: number; // VND / khách vượt tiêu chuẩn, tính 1 lần cả kỳ (cách Sam Villa)
  depositRate?: number; // 0.5 = cọc 50%
};

/** Giá một đêm: giá theo ngày > giá cuối tuần (đêm thứ Sáu, thứ Bảy) > giá gốc. */
export function nightPrice(rules: Pick<PriceRules, "basePrice" | "prices" | "weekendPrice">, date: string): number {
  const p = rules.prices?.[date];
  if (p) return p;
  const dow = new Date(date + "T12:00:00Z").getUTCDay();
  return rules.weekendPrice && (dow === 5 || dow === 6) ? rules.weekendPrice : rules.basePrice;
}

export type Quote = { nights: number; room: number; extraGuests: number; extraFee: number; total: number; deposit: number; perNight: { date: string; price: number }[] };

export function quote(rules: PriceRules, checkIn: string, checkOut: string, adults = 0, children = 0): Quote {
  const perNight: { date: string; price: number }[] = [];
  for (let d = checkIn; d < checkOut; d = addDays(d, 1)) perNight.push({ date: d, price: nightPrice(rules, d) });
  const room = perNight.reduce((s, n) => s + n.price, 0);
  const extraGuests = Math.max(0, adults - (rules.standardAdults ?? Infinity)) + Math.max(0, children - (rules.standardChildren ?? Infinity));
  const extraFee = extraGuests * (rules.extraGuestFee ?? 0);
  const total = room + extraFee;
  return { nights: perNight.length, room, extraGuests, extraFee, total, deposit: Math.round(total * (rules.depositRate ?? 0.5)), perNight };
}

/** Ngày hôm nay theo múi giờ của villa (Việt Nam mặc định). */
export function todayIn(timeZone = "Asia/Ho_Chi_Minh", now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
