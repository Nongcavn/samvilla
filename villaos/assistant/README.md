# Trợ lý AI giọng nói (VillaOS)

Chủ villa nói tiếng Việt → trình duyệt chuyển giọng thành chữ (Web Speech API, miễn phí) → `/api/assistant/chat` → Claude Haiku 5.5 dùng công cụ để làm việc trên dữ liệu villa → trả lời ngắn, trình duyệt đọc to.

## Gắn vào app
- Máy chủ: `assistantRoute(req, env, ctx, auth)` trong `route.js` (bọc `handleAssistantRequest`) cho `/api/assistant/*`, `auth = { userId, orgId, role }` đã kiểm. Cần `env.DB` (D1), `env.ANTHROPIC_API_KEY`; tùy chọn `env.ASSISTANT_MODEL` (mặc định `claude-haiku-5-5`). Gói npm: `@anthropic-ai/sdk`.
- Giao diện: `public/assistant.js` → `<villa-assistant api="/api/assistant"></villa-assistant>`.
- Bảng: `migrations/0003_assistant.sql`. Mọi SQL ở `store-d1.js`, theo lược đồ `0002_booking.sql` (villas, prices, bookings). Ghi đơn và khóa lịch qua `createBooking`/`findClashes` của `villaos/booking`: gắn bằng `route.js` (`assistantRoute`).
- Giá cuối tuần lưu ở `villas.config.weekendPrice`.

## Công cụ (14)
- Xem, chạy ngay: danh_sach_villa, xem_dat_phong, kiem_tra_lich_trong, bao_gia, bao_cao, xem_ban_nhap.
- Làm ngay (nội bộ, làm lại được): khoa_lich, mo_khoa_lich, ghi_chu_dat_phong, luu_ban_nhap (bài đăng, tin khách, mô tả listing).
- Cần bấm Xác nhận một chạm: them_dat_phong, xac_nhan_da_coc, huy_dat_phong, doi_gia.

Hành động cần xác nhận được lưu ở `assistant_actions`; bấm hai lần không chạy hai lần; lượt sau AI được báo kết quả. Trợ lý không đăng bài hay gửi tin ra ngoài, không đụng Airbnb/Agoda (nhắc chủ làm tay).

## Kiểm thử
`node assistant/assistant.test.mjs` (cần `better-sqlite3`): Claude giả + SQLite, kiểm 5 tình huống, chặn đọc chéo giữa hai chủ villa.
