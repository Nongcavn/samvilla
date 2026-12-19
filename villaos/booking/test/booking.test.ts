import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { makeD1 } from "./d1-sqlite";
import { handleBookingRequest, scheduledSync, parseICal, findConflicts, mergeRanges, quote } from "../src/index";

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
const NOW = new Date("2026-12-19T06:00:00Z");
const AUTH = { userId: "u1", orgId: "org1", role: "owner" };

let db: ReturnType<typeof makeD1>;
let feeds: Record<string, string | Error>;
const fetcher = (async (url: string) => {
  const f = feeds[url];
  if (f instanceof Error) throw f;
  if (f === undefined) return new Response("nope", { status: 404 });
  return new Response(f, { headers: { "Content-Type": "text/calendar" } });
}) as unknown as typeof fetch;

const env = () => ({ DB: db, PUBLIC_BASE_URL: "https://villaos.test" });
const call = (method: string, path: string, body?: unknown, auth: typeof AUTH | null = AUTH) =>
  handleBookingRequest(new Request("https://villaos.test" + path, { method, body: body ? JSON.stringify(body) : undefined, headers: { "Content-Type": "application/json" } }), env(), undefined, auth);

beforeEach(async () => {
  db = makeD1();
  db.raw.exec("INSERT INTO organization VALUES ('org1','Sam'),('org2','Khác')");
  feeds = {
    "https://www.airbnb.com/calendar/ical/1.ics": fx("airbnb.ics"),
    "https://admin.booking.com/ical/2.ics": fx("booking.ics"),
    "https://ycs.agoda.com/ical/3.ics": fx("agoda.ics"),
  };
  const r = await call("POST", "/api/villas", { name: "Sam Villa Riverside", slug: "sam-riverside", base_price: 8000000, config: { standardAdults: 12, standardChildren: 4, extraGuestFee: 300000, maxGuests: 19, contact: { zalo: "0931537886" } } });
  expect(r.status).toBe(201);
  for (const [id, kind, url] of [["airbnb", "airbnb", "https://www.airbnb.com/calendar/ical/1.ics"], ["booking", "booking", "https://admin.booking.com/ical/2.ics"], ["agoda-44928810", "agoda", "https://ycs.agoda.com/ical/3.ics"]]) {
    expect((await call("POST", "/api/villas/sam-riverside/channels", { id, kind, label: kind, import_url: url })).status).toBe(200);
  }
});

describe("lõi lịch", () => {
  it("đọc feed Airbnb thật (dòng gập, DATE)", () => {
    const ev = parseICal(fx("airbnb.ics"));
    expect(ev.map((e) => [e.startDate, e.endDate, e.summary])).toEqual([["2027-01-06", "2027-01-09", "Reserved"], ["2027-03-12", "2027-03-16", "Airbnb (Not available)"]]);
  });
  it("ngày trả phòng = ngày nhận phòng không tính là trùng", () => {
    const b = (id: string, ci: string, co: string) => ({ id, source: id, status: "confirmed", check_in: ci, check_out: co });
    expect(findConflicts([b("a", "2027-01-01", "2027-01-03"), b("b", "2027-01-03", "2027-01-05")])).toEqual([]);
    expect(findConflicts([b("a", "2027-01-01", "2027-01-04"), b("b", "2027-01-03", "2027-01-05")])[0].firstNight).toBe("2027-01-03");
  });
  it("giữ chỗ hết hạn thì không còn chiếm lịch", () => {
    const p = { id: "p", source: "direct", status: "pending", check_in: "2027-01-01", check_out: "2027-01-04", hold_until: "2026-12-19T05:00:00Z" };
    const c = { id: "c", source: "airbnb", status: "confirmed", check_in: "2027-01-02", check_out: "2027-01-03" };
    expect(findConflicts([p, c], NOW.toISOString())).toEqual([]);
  });
  it("giá cuối tuần cho đêm thứ Sáu, thứ Bảy; giá theo ngày ưu tiên hơn", () => {
    // 2027-03-05 là thứ Sáu
    const q = quote({ basePrice: 8e6, weekendPrice: 9e6, prices: { "2027-03-06": 12e6 } }, "2027-03-04", "2027-03-08");
    expect(q.perNight.map((n) => n.price)).toEqual([8e6, 9e6, 12e6, 8e6]);
  });
  it("gộp khoảng nối nhau", () => {
    expect(mergeRanges([{ start: "2027-01-03", end: "2027-01-05" }, { start: "2027-01-01", end: "2027-01-03" }, { start: "2027-01-07", end: "2027-01-08" }]))
      .toEqual([{ start: "2027-01-01", end: "2027-01-05" }, { start: "2027-01-07", end: "2027-01-08" }]);
  });
  it("báo giá giống trang Sam Villa (giá Tết + phụ thu 1 lần)", () => {
    const q = quote({ basePrice: 8e6, prices: { "2027-02-06": 10e6 }, standardAdults: 12, standardChildren: 4, extraGuestFee: 3e5 }, "2027-02-05", "2027-02-07", 14, 4);
    expect(q).toMatchObject({ nights: 2, room: 18e6, extraGuests: 2, extraFee: 6e5, total: 18.6e6, deposit: 9.3e6 });
  });
});

describe("đồng bộ iCal", () => {
  it("nhập 3 kênh, phát hiện Airbnb và Booking.com trùng đêm 8/1", async () => {
    const [res] = await scheduledSync({ DB: db }, { fetcher, now: NOW });
    expect(res.results.every((r) => r.ok)).toBe(true);
    expect(Object.fromEntries(res.results.map((r) => [r.channel, r.added]))).toEqual({ airbnb: 2, booking: 1, "agoda-44928810": 1 });
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0]).toMatchObject({ firstNight: "2027-01-08" });
    // lần chạy sau không báo lại cùng một vụ trùng
    const [again] = await scheduledSync({ DB: db }, { fetcher, now: NOW });
    expect(again.conflicts).toHaveLength(0);
  });

  it("khách hủy trên kênh → sự kiện biến mất → đánh dấu cancelled và mở lại ngày", async () => {
    await scheduledSync({ DB: db }, { fetcher, now: NOW });
    feeds["https://ycs.agoda.com/ical/3.ics"] = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n";
    const [res] = await scheduledSync({ DB: db }, { fetcher, now: NOW });
    expect(res.results.find((r) => r.channel === "agoda-44928810")?.cancelled).toBe(1);
    const row = db.raw.prepare("SELECT status FROM bookings WHERE source='agoda-44928810'").get() as { status: string };
    expect(row.status).toBe("cancelled");
  });

  it("feed lỗi hoặc cắt dở → GIỮ dữ liệu cũ, ghi lỗi", async () => {
    await scheduledSync({ DB: db }, { fetcher, now: NOW });
    feeds["https://www.airbnb.com/calendar/ical/1.ics"] = fx("airbnb.ics").slice(0, 200);
    feeds["https://ycs.agoda.com/ical/3.ics"] = new Error("timeout");
    const [res] = await scheduledSync({ DB: db }, { fetcher, now: NOW });
    expect(res.results.filter((r) => !r.ok).map((r) => r.channel).sort()).toEqual(["agoda-44928810", "airbnb"]);
    const n = db.raw.prepare("SELECT COUNT(*) n FROM bookings WHERE status='confirmed'").get() as { n: number };
    expect(n.n).toBe(4);
    const ch = db.raw.prepare("SELECT last_status FROM channels WHERE id='airbnb'").get() as { last_status: string };
    expect(ch.last_status).toMatch(/^Lỗi/);
  });

  it("feed xuất cho Airbnb có ngày Agoda + Booking, không có ngày của chính Airbnb, không lộ tên khách", async () => {
    await scheduledSync({ DB: db }, { fetcher, now: NOW });
    await call("POST", "/api/villas/sam-riverside/bookings", { check_in: "2027-04-12", check_out: "2027-04-15", guest_name: "Lưu Tú Uyên", guest_phone: "0900000000" });
    const villa = db.raw.prepare("SELECT feed_token FROM villas").get() as { feed_token: string };
    const res = await call("GET", `/ical/sam-riverside/${villa.feed_token}/for-airbnb.ics`, undefined, null);
    expect(res.headers.get("content-type")).toContain("text/calendar");
    const ev = parseICal(await res.text());
    expect(ev.map((e) => [e.startDate, e.endDate])).toEqual([["2027-01-08", "2027-01-10"], ["2027-02-02", "2027-02-06"], ["2027-04-12", "2027-04-15"]]);
    expect(ev.every((e) => e.uid.startsWith("villaos-") && e.summary === "Not available")).toBe(true);
    // token sai → 404
    expect((await call("GET", `/ical/sam-riverside/sai/for-airbnb.ics`, undefined, null)).status).toBe(404);
  });

  it("feed của mình bị kênh khác phản chiếu lại thì không nhập (chống vòng lặp)", async () => {
    await scheduledSync({ DB: db }, { fetcher, now: NOW });
    const villa = db.raw.prepare("SELECT feed_token FROM villas").get() as { feed_token: string };
    const ours = await (await call("GET", `/ical/sam-riverside/${villa.feed_token}/for-airbnb.ics`, undefined, null)).text();
    feeds["https://www.airbnb.com/calendar/ical/1.ics"] = ours;
    const [res] = await scheduledSync({ DB: db }, { fetcher, now: NOW });
    expect(res.results.find((r) => r.channel === "airbnb")?.added).toBe(0);
  });
});

describe("đặt trực tiếp", () => {
  const req = (over: Record<string, unknown> = {}) => call("POST", "/api/public/v/sam-riverside/requests", { check_in: "2027-05-01", check_out: "2027-05-03", name: "Minh", phone: "0912345678", adults: 13, children: 0, ...over }, null);

  it("tạo yêu cầu, tính giá, giữ chỗ và chặn khách thứ hai", async () => {
    const r1 = await req();
    expect(r1.status).toBe(201);
    const j = await r1.json() as { id: string; quote: { total: number } };
    expect(j.id).toMatch(/^SAM-/);
    expect(j.quote.total).toBe(16_300_000);
    const r2 = await req({ check_in: "2027-05-02", check_out: "2027-05-04" });
    expect(r2.status).toBe(409);
  });

  it("10 khách bấm cùng lúc cùng ngày → chỉ 1 người được", async () => {
    const all = await Promise.all(Array.from({ length: 10 }, () => req()));
    expect(all.filter((r) => r.status === 201)).toHaveLength(1);
  });

  it("chủ xác nhận → chặn lịch; từ chối → mở lại ngày", async () => {
    const { id } = await (await req()).json() as { id: string };
    expect((await call("POST", `/api/villas/sam-riverside/bookings/${id}/confirm`)).status).toBe(200);
    const pub = await (await call("GET", "/api/public/v/sam-riverside", undefined, null)).json() as { booked: string[][] };
    expect(pub.booked).toContainEqual(["2027-05-01", "2027-05-03"]);
    await call("POST", `/api/villas/sam-riverside/bookings/${id}/cancel`);
    const pub2 = await (await call("GET", "/api/public/v/sam-riverside", undefined, null)).json() as { booked: string[][] };
    expect(pub2.booked).not.toContainEqual(["2027-05-01", "2027-05-03"]);
  });

  it("chặn ngày trùng với đặt phòng từ kênh", async () => {
    await scheduledSync({ DB: db }, { fetcher, now: NOW });
    expect((await req({ check_in: "2027-02-05", check_out: "2027-02-07" })).status).toBe(409);
    expect((await req({ check_in: "2027-02-06", check_out: "2027-02-08" })).status).toBe(201); // nhận phòng đúng ngày Agoda trả
  });

  it("kiểm tra đầu vào", async () => {
    expect((await req({ check_in: "2020-01-01", check_out: "2020-01-02" })).status).toBe(400);
    expect((await req({ adults: 25 })).status).toBe(400);
    expect((await req({ name: "" })).status).toBe(400);
    expect((await req({ check_out: "2027-05-01" })).status).toBe(400);
  });

  it("trang /v/:slug có dữ liệu nhúng sẵn, an toàn trước </script>", async () => {
    await call("PUT", "/api/villas/sam-riverside/settings", { config: { lead: { vi: "</script><script>alert(1)</script>" } } });
    const html = await (await call("GET", "/v/sam-riverside", undefined, null)).text();
    expect(html).toContain("<title>Đặt phòng Sam Villa Riverside</title>");
    expect(html).toContain('"slug":"sam-riverside"');
    expect(html).not.toContain("</script><script>alert(1)");
  });
});

describe("phân quyền", () => {
  it("chủ villa khác không xem / sửa được", async () => {
    const other = { userId: "u2", orgId: "org2", role: "owner" };
    expect((await call("GET", "/api/villas/sam-riverside/calendar", undefined, other)).status).toBe(404);
    expect((await call("POST", "/api/villas/sam-riverside/sync", undefined, null)).status).toBe(401);
    expect((await call("POST", "/api/villas/sam-riverside/channels", { id: "airbnb", kind: "airbnb" }, other)).status).toBe(404);
  });
  it("mã kênh đã thuộc villa khác thì không chiếm được", async () => {
    await call("POST", "/api/villas", { name: "B", slug: "villa-b" }, { userId: "u2", orgId: "org2", role: "owner" });
    expect((await call("POST", "/api/villas/villa-b/channels", { id: "airbnb", kind: "airbnb", import_url: "https://x.test/a.ics" }, { userId: "u2", orgId: "org2", role: "owner" })).status).toBe(409);
  });
});
