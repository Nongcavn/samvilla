// Chạy thử không cần Cloudflare: npm run dev → http://localhost:8787/v/sam-riverside
// Dùng SQLite trong bộ nhớ thay D1, nạp sẵn Sam Villa từ scripts/sam-villa.seed.json.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { makeD1 } from "../test/d1-sqlite";
import { handleBookingRequest } from "../src/index";

const db = makeD1();
const seed = JSON.parse(readFileSync(new URL("./sam-villa.seed.json", import.meta.url), "utf8"));
const v = seed.villa;
db.raw.exec("INSERT INTO organization VALUES ('org-sam','Sam Villa')");
db.raw.prepare("INSERT INTO villas (id, org_id, slug, name, feed_token, base_price, min_nights, hold_hours, config) VALUES (?,?,?,?,?,?,?,?,?)")
  .run(v.id, "org-sam", v.slug, v.name, "devtoken", v.base_price, v.min_nights, v.hold_hours, JSON.stringify(v.config));
for (const [d, p] of Object.entries(seed.prices)) db.raw.prepare("INSERT INTO prices VALUES (?,?,?)").run(v.id, d, p as number);
for (const ch of seed.channels) db.raw.prepare("INSERT INTO channels (id, villa_id, kind, label) VALUES (?,?,?,?)").run(ch.id, v.id, ch.kind, ch.label);
// Lịch đang kín của Sam Villa (lấy từ availability.json của trang GitHub Pages)
try {
  const a = JSON.parse(readFileSync(new URL("../../../availability.json", import.meta.url), "utf8"));
  a.booked.forEach(([ci, co]: string[], i: number) => db.raw.prepare("INSERT INTO bookings (id, villa_id, source, status, check_in, check_out) VALUES (?,?,?,?,?,?)").run(`seed-${i}`, v.id, "airbnb-939436201116303148", "confirmed", ci, co));
} catch {}

const port = Number(process.env.PORT ?? 8787);
createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const auth = req.headers["x-dev-org"] ? { userId: "dev", orgId: String(req.headers["x-dev-org"]), role: "owner" } : null;
  const r = await handleBookingRequest(new Request(`http://localhost:${port}${req.url}`, { method: req.method, headers: req.headers as HeadersInit, body: chunks.length ? Buffer.concat(chunks) : undefined }), { DB: db }, undefined, auth);
  res.writeHead(r.status, Object.fromEntries((r.headers as unknown as Map<string, string>).entries()));
  res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log(`http://localhost:${port}/v/${v.slug}`));
