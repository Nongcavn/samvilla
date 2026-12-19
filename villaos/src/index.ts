import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { createAuth, type Auth } from "./auth";
import type { AuthCtx, Env } from "./env";
import { handleAssistantRequest, handleBookingRequest, scheduledSync } from "./modules";

type Vars = { auth: Auth; user: AuthCtx | null };
const app = new Hono<{ Bindings: Env; Variables: Vars }>();

app.use("*", secureHeaders());

// Mỗi request tạo một phiên bản auth gắn với D1 của request đó.
app.use("*", async (c, next) => {
  c.set("auth", createAuth(c.env, new URL(c.req.url).origin));
  c.set("user", null);
  await next();
});

// Toàn bộ đăng nhập / phiên / doanh nghiệp / lời mời do Better Auth xử lý.
app.on(["GET", "POST"], "/api/auth/*", (c) => c.get("auth").handler(c.req.raw));

app.get("/api/health", (c) => c.json({ ok: true, app: c.env.APP_NAME }));
app.get("/api/config", (c) => c.json({ app: c.env.APP_NAME, google: !!(c.env.GOOGLE_CLIENT_ID && c.env.GOOGLE_CLIENT_SECRET) }));

/** Đọc phiên đăng nhập; gắn orgId đang chọn và vai trò trong org đó. */
async function loadUser(c: { get: (k: "auth") => Auth; req: { raw: Request }; env: Env }): Promise<AuthCtx | null> {
  const s = await c.get("auth").api.getSession({ headers: c.req.raw.headers });
  if (!s) return null;
  const orgId: string | null = s.session.activeOrganizationId ?? null;
  let role: AuthCtx["role"] = null;
  if (orgId) {
    const m = await c.env.DB.prepare('select role from "member" where "organizationId"=? and "userId"=?')
      .bind(orgId, s.user.id).first<{ role: string }>();
    role = (m?.role as AuthCtx["role"]) ?? null;
  }
  return { userId: s.user.id, email: s.user.email, name: s.user.name, orgId: role ? orgId : null, role };
}

// Các API cần đăng nhập.
app.use("/api/*", async (c, next) => {
  if (c.req.path.startsWith("/api/auth/") || c.req.path.startsWith("/api/public/") || c.req.path === "/api/health" || c.req.path === "/api/config") return next();
  const u = await loadUser(c);
  if (!u) return c.json({ error: "Bạn cần đăng nhập." }, 401);
  c.set("user", u);
  await next();
});

app.get("/api/me", async (c) => {
  const u = c.get("user")!;
  const orgs = await c.env.DB.prepare(
    'select o.id, o.name, o.slug, m.role from "member" m join "organization" o on o.id=m."organizationId" where m."userId"=? order by o."createdAt"',
  ).bind(u.userId).all();
  return c.json({ user: u, organizations: orgs.results });
});

/** Mọi API nghiệp vụ cần đã chọn doanh nghiệp. */
function needOrg(c: any): AuthCtx | Response {
  const u: AuthCtx = c.get("user");
  if (!u.orgId) return c.json({ error: "Hãy chọn hoặc tạo doanh nghiệp trước." }, 409);
  return u;
}

/** Chặn truy cập villa của doanh nghiệp khác trước khi chuyển cho module đặt phòng. */
app.all("/api/villas/:villa/*", async (c, next) => {
  const u = needOrg(c);
  if (u instanceof Response) return u;
  const v = await c.env.DB.prepare("select org_id from villas where id=?").bind(c.req.param("villa")).first<{ org_id: string }>()
    .catch(() => null);
  if (!v || v.org_id !== u.orgId) return c.json({ error: "Không tìm thấy villa." }, 404);
  await next();
});

const mount = (h: typeof handleBookingRequest, needsOrg: boolean) => async (c: any) => {
  let u: AuthCtx | null = c.get("user");
  if (needsOrg) { const r = needOrg(c); if (r instanceof Response) return r; u = r; }
  return (await h(c.req.raw, c.env, c.executionCtx, u)) ?? c.notFound();
};
// Danh sách villa của doanh nghiệp đang chọn.
app.get("/api/villas", async (c) => {
  const u = needOrg(c);
  if (u instanceof Response) return u;
  const r = await c.env.DB.prepare("select id, slug, name, base_price, min_nights from villas where org_id=? order by created_at").bind(u.orgId).all();
  return c.json({ villas: r.results });
});
app.all("/api/villas", mount(handleBookingRequest, true));
app.all("/api/villas/*", mount(handleBookingRequest, true));
app.all("/api/bookings/*", mount(handleBookingRequest, true));
app.all("/api/assistant/*", mount(handleAssistantRequest, true));
// Đường công khai (khách đặt phòng, nền tảng kéo lịch iCal): không cần đăng nhập.
app.all("/api/public/*", mount(handleBookingRequest, false));
app.all("/ical/*", mount(handleBookingRequest, false));
app.all("/v/*", mount(handleBookingRequest, false));

app.notFound((c) => (c.req.path.startsWith("/api/") ? c.json({ error: "Không có đường này." }, 404) : c.env.ASSETS.fetch(c.req.raw)));
app.onError((err, c) => { console.error(err); return c.json({ error: "Lỗi máy chủ." }, 500); });

export default {
  fetch: app.fetch,
  async scheduled(_e: ScheduledController, env: Env, ctx: ExecutionContext) { ctx.waitUntil(scheduledSync(env)); },
} satisfies ExportedHandler<Env>;
