// Đường dẫn HTTP của bộ phận Lịch và Đặt phòng (Hono). Worker chính gọi handleBookingRequest().
//
// Công khai (auth = null):
//   GET  /ical/:villa/:token/:file          feed iCal xuất cho kênh, file = for-<kênh>.ics
//   GET  /v/:slug                           trang đặt phòng trực tiếp của villa
//   GET  /api/public/v/:slug                cấu hình + lịch kín + giá (cho trang khách)
//   POST /api/public/v/:slug/requests       khách gửi yêu cầu đặt (giữ ngày hold_hours giờ, chống trùng nguyên tử)
// Chủ villa (auth bắt buộc, villa phải thuộc auth.orgId):
//   POST /api/villas                         tạo villa
//   GET  /api/villas/:villa/calendar         đặt phòng + kênh + link xuất + trùng lịch
//   PUT  /api/villas/:villa/settings         giá gốc, số đêm tối thiểu, giờ giữ chỗ, cấu hình trang
//   PUT  /api/villas/:villa/prices           { "2027-02-06": 10000000, ... } (giá 0 hoặc null = xóa)
//   POST /api/villas/:villa/channels         thêm/sửa kênh { id?, kind, label, import_url }
//   DELETE /api/villas/:villa/channels/:ch
//   POST /api/villas/:villa/sync             đồng bộ ngay
//   POST /api/villas/:villa/bookings         thêm đặt phòng tay / chặn ngày { check_in, check_out, kind: 'booking'|'block', force? }
//   POST /api/villas/:villa/bookings/:id/:action   action = confirm | decline | cancel
//   POST /api/villas/:villa/conflicts/resolve      { a, b }
import { Hono, type Context } from "hono";
import { isBlocking, isDate, nights, quote, todayIn } from "./availability";
import { addDays as addDaysSafe } from "./ical";
import { blockedRanges, buildFeed, exportUrl } from "./feed";
import { syncVilla } from "./sync";
import { createBooking, type NewBooking } from "./store";
import PAGE_HTML from "./page.html";
import type { Auth, BookingEnv, BookingRow, ChannelRow, VillaConfig, VillaRow } from "./types";

type Env = { Bindings: BookingEnv & { __auth: Auth } };
type C = Context<Env>;

const app = new Hono<Env>();

const json = (c: C, body: unknown, status = 200) => c.json(body as object, status as 200);
const err = (c: C, message: string, status = 400) => c.json({ error: message }, status as 400);

function cfg(v: VillaRow): VillaConfig {
  try { return JSON.parse(v.config || "{}"); } catch { return {}; }
}

function randomId(len: number, alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789") {
  const b = crypto.getRandomValues(new Uint8Array(len));
  return [...b].map((x) => alphabet[x % alphabet.length]).join("");
}

const baseUrl = (c: C) => c.env.PUBLIC_BASE_URL || new URL(c.req.url).origin;

async function priceMap(c: C, villa: VillaRow, from: string) {
  const rows = (await c.env.DB.prepare("SELECT date, price FROM prices WHERE villa_id=? AND date>=? ORDER BY date LIMIT 800").bind(villa.id, from).all<{ date: string; price: number }>()).results;
  return Object.fromEntries(rows.map((r) => [r.date, r.price]));
}

async function insertIfFree(c: C, b: NewBooking, nowIso: string, force = false) {
  return createBooking(c.env.DB, b, { force, now: new Date(nowIso) });
}

// ---------- Công khai ----------

app.get("/ical/:villa/:token/:file", async (c) => {
  const m = c.req.param("file").match(/^for-([a-z0-9_.-]+)\.ics$/i);
  if (!m) return c.text("Not found", 404);
  const villa = await c.env.DB.prepare("SELECT * FROM villas WHERE id=?").bind(c.req.param("villa")).first<VillaRow>();
  if (!villa || !safeEqual(villa.feed_token, c.req.param("token"))) return c.text("Not found", 404);
  const ics = await buildFeed(c.env.DB, villa, m[1]);
  return c.body(ics, 200, {
    "Content-Type": "text/calendar; charset=utf-8",
    "Cache-Control": "no-cache, no-store, must-revalidate",
    "Content-Disposition": `inline; filename="${villa.id}-for-${m[1]}.ics"`,
  });
});

async function publicData(c: C, villa: VillaRow) {
  const conf = cfg(villa);
  const today = todayIn(villa.timezone);
  const ranges = await blockedRanges(c.env.DB, villa);
  return {
    slug: villa.slug,
    villa: villa.name,
    updated: new Date().toISOString(),
    today,
    basePrice: villa.base_price,
    prices: await priceMap(c, villa, today),
    minNights: villa.min_nights,
    booked: ranges.map((r) => [r.start, r.end]),
    config: conf,
  };
}

app.get("/api/public/v/:slug", async (c) => {
  const villa = await c.env.DB.prepare("SELECT * FROM villas WHERE slug=?").bind(c.req.param("slug")).first<VillaRow>();
  if (!villa) return err(c, "Không tìm thấy villa", 404);
  c.header("Cache-Control", "no-store");
  return json(c, await publicData(c, villa));
});

app.get("/v/:slug", async (c) => {
  const villa = await c.env.DB.prepare("SELECT * FROM villas WHERE slug=?").bind(c.req.param("slug")).first<VillaRow>();
  if (!villa) return c.text("Không tìm thấy villa", 404);
  const boot = JSON.stringify(await publicData(c, villa)).replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, "");
  const conf = cfg(villa);
  const html = PAGE_HTML
    .replace("<title>Đặt phòng</title>", `<title>Đặt phòng ${escapeHtml(villa.name)}</title>`)
    .replace('<meta name="description" content="">', `<meta name="description" content="${escapeHtml(conf.lead?.vi ?? villa.name)}">`)
    .replace("/*__BOOT__*/null", () => boot);
  return c.html(html, 200, { "Cache-Control": "no-store" });
});

app.post("/api/public/v/:slug/requests", async (c) => {
  const villa = await c.env.DB.prepare("SELECT * FROM villas WHERE slug=?").bind(c.req.param("slug")).first<VillaRow>();
  if (!villa) return err(c, "Không tìm thấy villa", 404);
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return err(c, "Dữ liệu không hợp lệ");
  if (body.website) return json(c, { ok: true }); // bẫy bot
  const conf = cfg(villa);
  const ci = body.check_in, co = body.check_out;
  const name = String(body.name ?? "").trim().slice(0, 120);
  const phone = String(body.phone ?? "").trim().slice(0, 40);
  const adults = Number(body.adults), children = Number(body.children ?? 0);
  const note = String(body.note ?? "").trim().slice(0, 1000) || null;
  const today = todayIn(villa.timezone);
  if (!isDate(ci) || !isDate(co) || co <= ci) return err(c, "Ngày không hợp lệ");
  if (ci < today) return err(c, "Ngày nhận phòng đã qua");
  if (ci > addDaysSafe(today, 550)) return err(c, "Chỉ nhận đặt trong vòng 18 tháng");
  if (nights(ci, co) < villa.min_nights) return err(c, `Cần ở tối thiểu ${villa.min_nights} đêm`);
  if (nights(ci, co) > 60) return err(c, "Tối đa 60 đêm mỗi yêu cầu");
  if (!name || !phone) return err(c, "Cần họ tên và số điện thoại");
  if (!Number.isInteger(adults) || adults < 1 || !Number.isInteger(children) || children < 0) return err(c, "Số khách không hợp lệ");
  if (conf.maxGuests && adults + children > conf.maxGuests) return err(c, `Tối đa ${conf.maxGuests} khách`);

  const q = quote({ basePrice: villa.base_price, prices: await priceMap(c, villa, ci), weekendPrice: conf.weekendPrice, standardAdults: conf.standardAdults, standardChildren: conf.standardChildren, extraGuestFee: conf.extraGuestFee, depositRate: conf.depositRate }, ci, co, adults, children);
  const now = new Date();
  const holdUntil = villa.hold_hours > 0 ? new Date(now.getTime() + villa.hold_hours * 3600e3).toISOString() : now.toISOString();
  const prefix = (villa.slug.replace(/[^a-z0-9]/gi, "").slice(0, 3) || "VL").toUpperCase();
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = `${prefix}-${randomId(5)}`;
    try {
      const ok = await insertIfFree(c, { id, villa_id: villa.id, source: "direct", status: "pending", check_in: ci, check_out: co, hold_until: holdUntil, guest_name: name, guest_phone: phone, adults, children, total: q.total, note, ical_uid: null }, now.toISOString());
      if (!ok) return err(c, "Rất tiếc, vừa có người đặt trùng ngày. Hãy chọn ngày khác.", 409);
      return json(c, { ok: true, id, holdUntil, quote: q }, 201);
    } catch (e) {
      if (!String(e).includes("UNIQUE")) throw e; // trùng mã thì thử mã khác
    }
  }
  return err(c, "Thử lại sau", 500);
});

// ---------- Chủ villa ----------

async function ownVilla(c: C): Promise<VillaRow | Response> {
  const auth = c.env.__auth;
  if (!auth) return err(c, "Cần đăng nhập", 401);
  const villa = await c.env.DB.prepare("SELECT * FROM villas WHERE id=? AND org_id=?").bind(c.req.param("villa"), auth.orgId).first<VillaRow>();
  return villa ?? err(c, "Không tìm thấy villa", 404);
}

app.post("/api/villas", async (c) => {
  const auth = c.env.__auth;
  if (!auth) return err(c, "Cần đăng nhập", 401);
  const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const name = String(b.name ?? "").trim();
  const slug = String(b.slug ?? "").trim().toLowerCase();
  if (!name || !/^[a-z0-9][a-z0-9-]{1,48}$/.test(slug)) return err(c, "Cần tên villa và slug (chữ thường, số, gạch ngang)");
  const id = String(b.id ?? slug);
  const token = randomId(24, "abcdefghijkmnpqrstuvwxyz23456789");
  try {
    await c.env.DB.prepare("INSERT INTO villas (id, org_id, slug, name, feed_token, base_price, min_nights, hold_hours, config) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(id, auth.orgId, slug, name, token, Number(b.base_price ?? 0) || 0, Number(b.min_nights ?? 1) || 1, Number(b.hold_hours ?? 12), JSON.stringify(b.config ?? {})).run();
  } catch (e) {
    if (String(e).includes("UNIQUE")) return err(c, "Slug hoặc mã villa đã có người dùng", 409);
    throw e;
  }
  return json(c, { ok: true, id, slug, pageUrl: `${baseUrl(c)}/v/${slug}` }, 201);
});

app.get("/api/villas/:villa/calendar", async (c) => {
  const villa = await ownVilla(c);
  if (villa instanceof Response) return villa;
  const from = c.req.query("from") ?? addDaysSafe(todayIn(villa.timezone), -30);
  const to = c.req.query("to") ?? addDaysSafe(from, 400);
  const db = c.env.DB;
  const [bookings, channels, conflicts] = await Promise.all([
    db.prepare("SELECT * FROM bookings WHERE villa_id=? AND check_out>? AND check_in<? ORDER BY check_in").bind(villa.id, from, to).all<BookingRow>(),
    db.prepare("SELECT * FROM channels WHERE villa_id=? ORDER BY label").bind(villa.id).all<ChannelRow>(),
    db.prepare("SELECT * FROM conflicts WHERE villa_id=? AND resolved=0").bind(villa.id).all(),
  ]);
  const now = new Date().toISOString();
  return json(c, {
    villa: { id: villa.id, slug: villa.slug, name: villa.name, base_price: villa.base_price, min_nights: villa.min_nights, hold_hours: villa.hold_hours, config: cfg(villa) },
    pageUrl: `${baseUrl(c)}/v/${villa.slug}`,
    bookings: bookings.results.map((b) => ({ ...b, blocking: isBlocking(b, now) })),
    channels: channels.results.map((ch) => ({ ...ch, export_url: exportUrl(baseUrl(c), villa, ch.id) })),
    conflicts: conflicts.results,
    prices: await priceMap(c, villa, from),
  });
});

app.put("/api/villas/:villa/settings", async (c) => {
  const villa = await ownVilla(c);
  if (villa instanceof Response) return villa;
  const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const num = (k: string, d: number) => (b[k] === undefined ? d : Math.max(0, Math.round(Number(b[k]) || 0)));
  const config = b.config === undefined ? villa.config : JSON.stringify({ ...cfg(villa), ...(b.config as object) });
  await c.env.DB.prepare("UPDATE villas SET name=?, base_price=?, min_nights=?, hold_hours=?, config=? WHERE id=?")
    .bind(typeof b.name === "string" && b.name.trim() ? b.name.trim() : villa.name, num("base_price", villa.base_price), Math.max(1, num("min_nights", villa.min_nights)), num("hold_hours", villa.hold_hours), config, villa.id).run();
  return json(c, { ok: true });
});

app.put("/api/villas/:villa/prices", async (c) => {
  const villa = await ownVilla(c);
  if (villa instanceof Response) return villa;
  const b = await c.req.json().catch(() => null) as Record<string, number | null> | null;
  if (!b) return err(c, "Dữ liệu không hợp lệ");
  const stmts = [];
  for (const [d, p] of Object.entries(b)) {
    if (!isDate(d)) return err(c, `Ngày sai: ${d}`);
    stmts.push(p ? c.env.DB.prepare("INSERT INTO prices (villa_id, date, price) VALUES (?,?,?) ON CONFLICT(villa_id, date) DO UPDATE SET price=excluded.price").bind(villa.id, d, Math.round(Number(p)))
      : c.env.DB.prepare("DELETE FROM prices WHERE villa_id=? AND date=?").bind(villa.id, d));
  }
  for (let i = 0; i < stmts.length; i += 90) await c.env.DB.batch(stmts.slice(i, i + 90));
  return json(c, { ok: true, count: stmts.length });
});

app.post("/api/villas/:villa/channels", async (c) => {
  const villa = await ownVilla(c);
  if (villa instanceof Response) return villa;
  const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const kind = String(b.kind ?? "other").toLowerCase();
  const label = String(b.label ?? kind).trim().slice(0, 80);
  const url = b.import_url ? String(b.import_url).trim() : null;
  if (url && !/^https:\/\/[^\s]+$/i.test(url)) return err(c, "Link iCal phải bắt đầu bằng https://");
  const id = String(b.id ?? `${kind}-${randomId(4, "abcdefghjkmnpqrstuvwxyz23456789")}`).toLowerCase();
  if (!/^[a-z0-9_.-]{2,40}$/.test(id) || ["direct", "block"].includes(id)) return err(c, "Mã kênh không hợp lệ");
  const other = await c.env.DB.prepare("SELECT villa_id FROM channels WHERE id=?").bind(id).first<{ villa_id: string }>();
  if (other && other.villa_id !== villa.id) return err(c, "Mã kênh đã được dùng", 409);
  await c.env.DB.prepare("INSERT INTO channels (id, villa_id, kind, label, import_url) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, label=excluded.label, import_url=excluded.import_url")
    .bind(id, villa.id, kind, label, url).run();
  return json(c, { ok: true, id, export_url: exportUrl(baseUrl(c), villa, id) });
});

app.delete("/api/villas/:villa/channels/:ch", async (c) => {
  const villa = await ownVilla(c);
  if (villa instanceof Response) return villa;
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM channels WHERE id=? AND villa_id=?").bind(c.req.param("ch"), villa.id),
    c.env.DB.prepare("UPDATE bookings SET status='cancelled', updated_at=? WHERE villa_id=? AND source=? AND status='confirmed'").bind(new Date().toISOString(), villa.id, c.req.param("ch")),
  ]);
  return json(c, { ok: true });
});

app.post("/api/villas/:villa/sync", async (c) => {
  const villa = await ownVilla(c);
  if (villa instanceof Response) return villa;
  return json(c, await syncVilla(c.env.DB, villa));
});

app.post("/api/villas/:villa/bookings", async (c) => {
  const villa = await ownVilla(c);
  if (villa instanceof Response) return villa;
  const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const ci = b.check_in, co = b.check_out;
  if (!isDate(ci) || !isDate(co) || co <= ci) return err(c, "Ngày không hợp lệ");
  const block = b.kind === "block";
  const id = String(b.id ?? (block ? `BLOCK-${randomId(5)}` : `${(villa.slug.replace(/[^a-z0-9]/gi, "").slice(0, 3) || "VL").toUpperCase()}-${randomId(5)}`)).slice(0, 60);
  const num = (k: string) => (b[k] === undefined || b[k] === null || b[k] === "" ? null : Number(b[k]));
  const ok = await insertIfFree(c, {
    id, villa_id: villa.id, source: block ? "block" : String(b.source ?? "direct").slice(0, 40), status: "confirmed", check_in: ci, check_out: co, hold_until: null,
    guest_name: (b.guest_name as string) ?? null, guest_phone: (b.guest_phone as string) ?? null, adults: num("adults"), children: num("children"), total: num("total"), note: (b.note as string) ?? null, ical_uid: null,
  }, new Date().toISOString(), b.force === true);
  if (!ok) return err(c, "Trùng lịch với đặt phòng đang có. Gửi force: true nếu vẫn muốn thêm.", 409);
  return json(c, { ok: true, id }, 201);
});

app.post("/api/villas/:villa/bookings/:id/:action", async (c) => {
  const villa = await ownVilla(c);
  if (villa instanceof Response) return villa;
  const action = c.req.param("action");
  const id = c.req.param("id");
  const now = new Date().toISOString();
  const bk = await c.env.DB.prepare("SELECT * FROM bookings WHERE id=? AND villa_id=?").bind(id, villa.id).first<BookingRow>();
  if (!bk) return err(c, "Không tìm thấy đặt phòng", 404);
  if (action === "confirm") {
    if (bk.status !== "pending") return err(c, "Chỉ xác nhận được yêu cầu đang chờ");
    // Xác nhận chỉ khi không có đặt phòng KHÁC đã chiếm lịch (hết hạn giữ chỗ trong lúc chờ vẫn xác nhận được nếu ngày còn trống).
    const r = await c.env.DB.prepare(
      "UPDATE bookings SET status='confirmed', hold_until=NULL, updated_at=? WHERE id=? AND villa_id=? AND status='pending' AND NOT EXISTS (SELECT 1 FROM bookings o WHERE o.villa_id=? AND o.id<>? AND o.check_in<? AND o.check_out>? AND (o.status='confirmed' OR (o.status='pending' AND o.hold_until>?)))",
    ).bind(now, id, villa.id, villa.id, id, bk.check_out, bk.check_in, now).run();
    if (!r.meta.changes) return err(c, "Ngày này đã có đặt phòng khác, không xác nhận được", 409);
  } else if (action === "decline" || action === "cancel") {
    await c.env.DB.prepare("UPDATE bookings SET status=?, hold_until=NULL, updated_at=? WHERE id=? AND villa_id=?").bind(action === "decline" ? "declined" : "cancelled", now, id, villa.id).run();
  } else return err(c, "Thao tác không hợp lệ", 404);
  return json(c, { ok: true });
});

app.post("/api/villas/:villa/conflicts/resolve", async (c) => {
  const villa = await ownVilla(c);
  if (villa instanceof Response) return villa;
  const b = await c.req.json().catch(() => ({})) as Record<string, string>;
  await c.env.DB.prepare("UPDATE conflicts SET resolved=1 WHERE villa_id=? AND booking_a=? AND booking_b=?").bind(villa.id, b.a, b.b).run();
  return json(c, { ok: true });
});

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}
function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}

export { app as bookingApp };

/** Worker chính gọi hàm này cho /ical/*, /v/*, /api/public/v/*, /api/villas*. Trả 404 nếu không khớp đường nào. */
export function handleBookingRequest(req: Request, env: BookingEnv, ctx?: ExecutionContextLike, auth: Auth = null): Response | Promise<Response> {
  return app.fetch(req, { ...env, __auth: auth }, ctx as never);
}
type ExecutionContextLike = { waitUntil(p: Promise<unknown>): void; passThroughOnException?(): void };
