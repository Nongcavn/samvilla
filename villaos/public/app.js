// VillaOS: khung giao diện (đăng nhập, doanh nghiệp, nhóm, các tab module)
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const toast = (m) => { const t = $("#toast"); t.textContent = m; t.classList.add("on"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("on"), 2600); };
const ROLE = { owner: "Chủ", admin: "Quản lý", member: "Nhân viên" };

async function api(path, opts = {}) {
  const r = await fetch(path, {
    method: opts.body ? "POST" : "GET", credentials: "include", ...opts,
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let data = null; try { data = await r.json(); } catch {}
  if (!r.ok) { const e = new Error((data && (data.error || data.message)) || `Lỗi ${r.status}`); e.status = r.status; throw e; }
  return data;
}

const S = { cfg: {}, me: null, orgs: [], org: null };

// ---------- đăng nhập ----------
function viewLogin(step = "email", email = "") {
  $("#hdr").hidden = true;
  $("#main").innerHTML = `<div class="auth"><h1>${esc(S.cfg.app || "VillaOS")}</h1>
   <p class="mute">Quản lý villa của bạn ở một nơi. Đăng nhập bằng email, không cần mật khẩu.</p>
   ${step === "email" ? `<form id="f1"><label for="em">Email</label><input id="em" type="email" autocomplete="email" required value="${esc(email)}" placeholder="ban@gmail.com"><button class="btn">Gửi mã đăng nhập</button></form>`
    : `<form id="f2"><p>Mã 6 số đã gửi tới <b>${esc(email)}</b>.</p><input id="otp" class="otp" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required aria-label="Mã đăng nhập"><button class="btn">Đăng nhập</button><button type="button" class="btn g" id="back">Đổi email</button></form>`}
   ${S.cfg.google ? `<div class="or">hoặc</div><button class="btn g" id="gg" style="width:100%">Đăng nhập bằng Google</button>` : ""}
   <div class="warnline" id="w"></div></div>`;
  const w = $("#w");
  $("#f1")?.addEventListener("submit", async (e) => {
    e.preventDefault(); const em = $("#em").value.trim(); const b = e.submitter; b.disabled = true; w.textContent = "";
    try { await api("/api/auth/email-otp/send-verification-otp", { body: { email: em, type: "sign-in" } }); viewLogin("otp", em); $("#otp").focus(); }
    catch (err) { w.textContent = err.message; b.disabled = false; }
  });
  $("#f2")?.addEventListener("submit", async (e) => {
    e.preventDefault(); const b = e.submitter; b.disabled = true; w.textContent = "";
    try { await api("/api/auth/sign-in/email-otp", { body: { email, otp: $("#otp").value.trim() } }); await boot(); }
    catch (err) { w.textContent = err.status === 400 || err.status === 401 ? "Mã không đúng hoặc đã hết hạn." : err.message; b.disabled = false; }
  });
  $("#back")?.addEventListener("click", () => viewLogin("email", email));
  $("#gg")?.addEventListener("click", async () => {
    try { const r = await api("/api/auth/sign-in/social", { body: { provider: "google", callbackURL: location.pathname + location.hash } }); location.href = r.url; }
    catch (err) { w.textContent = err.message; }
  });
}

// ---------- tạo doanh nghiệp ----------
const slugify = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "villa";
function viewCreateOrg(first) {
  $("#hdr").hidden = !!first;
  $("#main").innerHTML = `<div class="auth"><h1>${first ? "Chào mừng!" : "Thêm doanh nghiệp"}</h1>
   <p class="mute">Đặt tên cho cơ sở kinh doanh của bạn (ví dụ tên villa hoặc tên hộ kinh doanh). Bạn có thể quản lý nhiều villa trong đó.</p>
   <form id="fo"><label for="on">Tên doanh nghiệp</label><input id="on" required maxlength="80" placeholder="Sam Villa"><button class="btn">Tạo</button>${first ? "" : '<button type="button" class="btn g" id="cx">Hủy</button>'}</form><div class="warnline" id="w"></div></div>`;
  $("#cx")?.addEventListener("click", () => render());
  $("#fo").addEventListener("submit", async (e) => {
    e.preventDefault(); const name = $("#on").value.trim(); const b = e.submitter; b.disabled = true;
    try {
      const o = await api("/api/auth/organization/create", { body: { name, slug: `${slugify(name)}-${Math.random().toString(36).slice(2, 6)}` } });
      await api("/api/auth/organization/set-active", { body: { organizationId: o.id } });
      await boot(); toast("Đã tạo doanh nghiệp");
    } catch (err) { $("#w").textContent = err.message; b.disabled = false; }
  });
}

// ---------- các tab ----------
const V = {};
const pending = (what) => `<div class="empty">${esc(what)} đang được xây dựng và sẽ xuất hiện ở đây.</div>`;
V["tong-quan"] = async () => `<div class="bar"><h2>Tổng quan</h2></div>
  <div class="kpis"><div class="kpi hi"><span>Doanh nghiệp</span><b style="font-size:22px">${esc(S.org?.name)}</b><span>Vai trò của bạn: ${esc(ROLE[S.me.user.role] || "")}</span></div>
  <div class="kpi"><span>Thành viên</span><b>${S.full?.members?.length ?? "…"}</b><span>Mời thêm ở tab Nhóm</span></div></div>
  ${pending("Báo cáo doanh thu, công suất và khách sắp đến")}`;
const vnd = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(+n || 0)) + " ₫";
const SRC = (s) => ({ direct: "Trực tiếp", block: "Chặn ngày" })[s] || s;
const fmtD = (d) => (d ? d.slice(8, 10) + "/" + d.slice(5, 7) : "");
const BST = { confirmed: ["Đã xác nhận", "#2b5fb4"], pending: ["Chờ xác nhận", "#c98a12"], cancelled: ["Đã hủy", "#c2412d"], declined: ["Từ chối", "#6b7a75"] };
const stTag = (b) => b.source === "block" ? '<span class="pill">Chặn ngày</span>' : `<span class="pill" style="background:${(BST[b.status] || [])[1] || "#8a7f72"};color:#fff">${esc((BST[b.status] || [b.status])[0])}</span>`;
V["villa"] = async () => {
  const { villas } = await api("/api/villas");
  return `<div class="bar"><h2>Villa</h2></div><div class="cols">
   <div class="panel"><h3>Villa của bạn (${villas.length})</h3>${villas.length ? `<table><tbody>${villas.map((v) => `<tr><td><b>${esc(v.name)}</b><div class="mute">${vnd(v.base_price)}/đêm</div></td><td><a href="/v/${esc(v.slug)}" target="_blank" rel="noopener">Trang đặt phòng</a></td></tr>`).join("")}</tbody></table>` : '<p class="mute">Chưa có villa nào.</p>'}</div>
   <div class="panel"><h3>Thêm villa</h3><form id="fv" style="display:grid;gap:10px"><input id="vn" required maxlength="80" placeholder="Tên villa" aria-label="Tên villa"><input id="vs" required pattern="[a-z0-9-]{3,40}" placeholder="dia-chi-trang (chữ thường, số, gạch nối)" aria-label="Địa chỉ trang"><input id="vp" type="number" min="0" step="1000" placeholder="Giá mỗi đêm (₫)" aria-label="Giá mỗi đêm"><button class="btn">Thêm villa</button></form></div></div>`;
};
async function allBookings() {
  const { villas } = await api("/api/villas");
  const cals = await Promise.all(villas.map((v) => api(`/api/villas/${encodeURIComponent(v.id)}/calendar`)));
  return { villas, cals };
}
V["lich"] = async () => {
  const { cals } = await allBookings(); const t = new Date().toISOString().slice(0, 10);
  if (!cals.length) return `<div class="bar"><h2>Lịch phòng</h2></div><div class="empty">Thêm villa trước để xem lịch.</div>`;
  return `<div class="bar"><h2>Lịch phòng</h2></div>` + cals.map((c) => {
    const bs = c.bookings.filter((b) => b.check_out >= t && !["cancelled", "declined"].includes(b.status)).sort((a, b) => (a.check_in < b.check_in ? -1 : 1));
    return `<div class="panel" style="margin-bottom:16px"><h3>${esc(c.villa.name)}</h3>${(c.conflicts || []).length ? `<div class="banner">Có ${c.conflicts.length} chỗ trùng lịch cần xử lý.</div>` : ""}${bs.length ? `<table><tbody>${bs.map((b) => `<tr><td>${fmtD(b.check_in)} → ${fmtD(b.check_out)}</td><td><b>${esc(b.guest_name || (b.source === "block" ? "Chặn ngày" : b.source))}</b><div class="mute">${esc(SRC(b.source))}</div></td><td>${stTag(b)}</td></tr>`).join("")}</tbody></table>` : '<p class="mute">Chưa có lịch sắp tới.</p>'}</div>`;
  }).join("");
};
V["dat-phong"] = async () => {
  const { cals } = await allBookings();
  const rows = cals.flatMap((c) => c.bookings.filter((b) => b.source !== "block").map((b) => ({ ...b, villa: c.villa.name }))).sort((a, b) => (a.check_in < b.check_in ? 1 : -1));
  return `<div class="bar"><h2>Đặt phòng</h2></div>${rows.length ? `<div class="panel"><table><thead><tr><th>Khách</th><th>Villa</th><th>Ngày</th><th>Trạng thái</th><th style="text-align:end">Tổng</th></tr></thead><tbody>${rows.map((b) => `<tr><td><b>${esc(b.guest_name || "—")}</b><div class="mute">${esc(b.guest_phone || SRC(b.source))}</div></td><td>${esc(b.villa)}</td><td>${fmtD(b.check_in)} → ${fmtD(b.check_out)}</td><td>${stTag(b)}</td><td style="text-align:end">${b.total ? vnd(b.total) : ""}</td></tr>`).join("")}</tbody></table></div>` : '<div class="empty">Chưa có đặt phòng nào.</div>'}`;
};
V["tro-ly"] = async () => { await import("/assistant.js"); return `<div class="bar"><h2>Trợ lý</h2></div><villa-assistant api="/api/assistant"></villa-assistant>`; };
V["nhom"] = async () => {
  const f = await api("/api/auth/organization/get-full-organization"); S.full = f;
  const canManage = ["owner", "admin"].includes(S.me.user.role);
  const inv = (f.invitations || []).filter((i) => i.status === "pending");
  return `<div class="bar"><h2>Nhóm của ${esc(f.name)}</h2></div><div class="cols">
   <div class="panel"><h3>Thành viên (${f.members.length})</h3><table><tbody>${f.members.map((m) => `<tr><td><b>${esc(m.user.name || m.user.email)}</b>${m.user.name ? `<div class="mute">${esc(m.user.email)}</div>` : ""}</td><td><span class="pill">${esc(ROLE[m.role] || m.role)}</span></td><td>${canManage && m.role !== "owner" && m.userId !== S.me.user.userId ? `<button class="btn g" data-rm="${esc(m.id)}">Gỡ</button>` : ""}</td></tr>`).join("")}</tbody></table></div>
   <div class="panel"><h3>Mời người cùng quản lý</h3>${canManage ? `<form id="fi" class="grp"><input id="ie" type="email" required placeholder="email@..." aria-label="Email người được mời" style="flex:1 1 220px"><select id="ir" aria-label="Vai trò" style="width:auto"><option value="member">Nhân viên</option><option value="admin">Quản lý</option></select><button class="btn">Gửi lời mời</button></form>` : '<p class="mute">Chỉ chủ hoặc quản lý mới mời được người mới.</p>'}
   ${inv.length ? `<h3 style="margin-top:16px">Đang chờ nhận lời</h3>${inv.map((i) => `<div class="grp" style="justify-content:space-between;margin:6px 0"><span>${esc(i.email)} · ${esc(ROLE[i.role] || i.role)}</span>${canManage ? `<button class="btn g" data-ci="${esc(i.id)}">Hủy</button>` : ""}</div>`).join("")}` : ""}
   <p class="note">Người được mời nhận email có đường dẫn, đăng nhập bằng đúng email đó là vào được.</p></div></div>`;
};

const route = () => (V[location.hash.slice(1)] ? location.hash.slice(1) : "tong-quan");
async function render() {
  const r = route();
  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === "#" + r));
  try { $("#main").innerHTML = await V[r](); }
  catch (err) { if (err.status === 401) return viewLogin(); $("#main").innerHTML = `<div class="banner">${esc(err.message)}</div>`; }
}
addEventListener("hashchange", () => { if (!S.me || !S.org) return boot(); if (!acceptInvite()) render(); });

$("#main").addEventListener("submit", async (e) => {
  if (e.target.id === "fv") {
    e.preventDefault(); const b = e.submitter; b.disabled = true;
    try { await api("/api/villas", { body: { name: $("#vn").value.trim(), slug: $("#vs").value.trim(), base_price: +$("#vp").value || 0 } }); toast("Đã thêm villa"); render(); }
    catch (err) { toast(err.message); b.disabled = false; }
    return;
  }
  if (e.target.id !== "fi") return; e.preventDefault(); const b = e.submitter; b.disabled = true;
  try { await api("/api/auth/organization/invite-member", { body: { email: $("#ie").value.trim(), role: $("#ir").value } }); toast("Đã gửi lời mời"); render(); }
  catch (err) { toast(err.message); b.disabled = false; }
});
$("#main").addEventListener("click", async (e) => {
  const t = e.target.closest("[data-rm],[data-ci]"); if (!t) return;
  if (t.dataset.arm !== "1") { t.dataset.arm = "1"; const o = t.textContent; t.textContent = "Bấm lần nữa"; setTimeout(() => { if (t.isConnected) { t.dataset.arm = ""; t.textContent = o; } }, 3000); return; }
  t.disabled = true;
  try {
    if (t.dataset.rm) await api("/api/auth/organization/remove-member", { body: { memberIdOrEmail: t.dataset.rm } });
    else await api("/api/auth/organization/cancel-invitation", { body: { invitationId: t.dataset.ci } });
    toast("Đã xong"); render();
  } catch (err) { toast(err.message); t.disabled = false; }
});
$("#logout").addEventListener("click", async () => { await api("/api/auth/sign-out", { body: {} }).catch(() => {}); S.me = null; viewLogin(); });
$("#orgsel").addEventListener("change", async (e) => {
  if (e.target.value === "+") return viewCreateOrg(false);
  await api("/api/auth/organization/set-active", { body: { organizationId: e.target.value } }); await boot();
});

// Đường dẫn lời mời: /#moi=<id>
function acceptInvite() {
  const m = location.hash.match(/^#moi=([\w-]+)/); if (!m || !S.me) return false;
  api("/api/auth/organization/accept-invitation", { body: { invitationId: m[1] } })
    .then(async (r) => { await api("/api/auth/organization/set-active", { body: { organizationId: r.invitation?.organizationId || r.member?.organizationId } }); location.hash = "#tong-quan"; await boot(); toast("Đã vào nhóm"); })
    .catch((err) => { location.hash = "#tong-quan"; toast("Không nhận được lời mời: " + err.message); });
  return true;
}

async function boot() {
  S.cfg = await api("/api/config").catch(() => ({}));
  try { S.me = await api("/api/me"); } catch (err) { if (err.status === 401) return viewLogin(); throw err; }
  if (acceptInvite()) return;
  S.orgs = S.me.organizations;
  if (!S.orgs.length) return viewCreateOrg(true);
  if (!S.me.user.orgId) { await api("/api/auth/organization/set-active", { body: { organizationId: S.orgs[0].id } }); return boot(); }
  S.org = S.orgs.find((o) => o.id === S.me.user.orgId);
  $("#hdr").hidden = false;
  $("#orgname").textContent = S.org.name;
  $("#sub").textContent = `${S.me.user.email} · ${ROLE[S.me.user.role] || ""}`;
  $("#orgsel").innerHTML = S.orgs.map((o) => `<option value="${esc(o.id)}"${o.id === S.org.id ? " selected" : ""}>${esc(o.name)}</option>`).join("") + '<option value="+">+ Thêm doanh nghiệp</option>';
  S.full = await api("/api/auth/organization/get-full-organization").catch(() => null);
  render();
}
boot();
