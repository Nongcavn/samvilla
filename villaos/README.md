# VillaOS

Web app quản lý villa dùng chung cho nhiều chủ villa. Mỗi chủ villa đăng nhập bằng email (mã 6 số, không mật khẩu) hoặc Google và chỉ thấy dữ liệu doanh nghiệp của mình. Chạy trên Cloudflare Workers + D1 (gói miễn phí đủ cho giai đoạn đầu).

## Cấu trúc

| Thư mục | Nội dung | Luồng phụ trách |
| --- | --- | --- |
| `src/` | Worker chính (Hono): đăng nhập, doanh nghiệp, phân quyền, gắn module | Nền tảng |
| `public/` | Giao diện (HTML/JS thuần, kế thừa giao diện app Sam Villa) | Nền tảng |
| `migrations/` | SQL D1: `0001_auth`, `0002_booking`, `0003_assistant` | Mỗi luồng một số |
| `booking/` | Villa, kênh iCal, đặt phòng, trang khách `/v/:slug` | Lịch và đặt phòng |
| `assistant/` | Trợ lý AI giọng nói `/api/assistant/*` | Trợ lý AI |

## Quy ước cho module

- Handler: `(req, env, ctx, auth) => Promise<Response | null>`, `auth = { userId, email, name, orgId, role }` hoặc `null` với đường công khai.
- Một *organization* (Better Auth) = một chủ villa. Vai trò: `owner`, `admin`, `member`.
- Bảng `villas` bắt buộc có `id`, `org_id` (→ `organization.id`), `slug` UNIQUE, `name`. Mọi truy vấn nghiệp vụ lọc theo `org_id`/`villa_id`.
- `/api/villas/:villa/*` đã được Worker chính kiểm villa thuộc doanh nghiệp đang chọn.
- Đường công khai: `/api/public/*`, `/ical/*`, `/v/*`. Cron 15 phút gọi `scheduledSync(env)`.

## Chạy thử

```bash
npm install
printf 'BETTER_AUTH_SECRET=%s\nDEV_LOG_OTP=1\n' "$(openssl rand -hex 32)" > .dev.vars
npm run db:migrate:local
npm run dev   # mã OTP in ra log
```

## Triển khai

`wrangler d1 create villaos` → dán `database_id` vào `wrangler.jsonc` → `npm run db:migrate:prod` → `wrangler secret put BETTER_AUTH_SECRET` (và `RESEND_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ANTHROPIC_API_KEY` khi có) → `npm run deploy`.

Gửi mã đăng nhập qua email cần một tên miền đã xác minh ở Resend (miễn phí 3.000 thư/tháng). Chưa có tên miền thì dùng đăng nhập Google.

## Mã nguồn tận dụng (đều giấy phép MIT)

- [better-auth/better-auth](https://github.com/better-auth/better-auth): đăng nhập, phiên, plugin `emailOTP` và `organization` (doanh nghiệp, thành viên, lời mời). Hỗ trợ D1 trực tiếp.
- [zpg6/better-auth-cloudflare](https://github.com/zpg6/better-auth-cloudflare), ví dụ `examples/hono`: cách gắn Better Auth vào Hono trên Workers.
- [Gribadan/RentTools.io](https://github.com/Gribadan/RentTools.io): bộ đọc/ghi iCal (dùng trong `booking/`).
- [jetaix/Innkeep](https://github.com/jetaix/Innkeep): tham khảo mô hình dữ liệu (dọn phòng, giá theo đêm, doanh thu) cho các module sau.
- Giao diện và màu sắc kế thừa từ app quản lý Sam Villa.
