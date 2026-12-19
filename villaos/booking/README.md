# VillaOS · Lịch và Đặt phòng

Bộ phận lo lịch của mọi villa trên VillaOS: đồng bộ Airbnb / Agoda / Booking.com / Vrbo qua iCal (nhập và xuất), chống trùng lịch, và trang đặt phòng trực tiếp riêng cho từng villa. Chạy trên Cloudflare Workers + D1, không dịch vụ trả phí nào.

## Tận dụng mã có sẵn

| Nguồn | Dùng gì |
|---|---|
| [Gribadan/RentTools.io](https://github.com/Gribadan/RentTools.io) (MIT) | `src/ical.ts` lấy nguyên bản (bộ đọc/ghi iCal không phụ thuộc thư viện, đã chạy thật với Airbnb, Booking.com, Vrbo) cùng 35 test gốc. Học thêm cách đồng bộ: feed lỗi thì giữ dữ liệu cũ, UID băm để không lộ tên khách, tiền tố UID riêng để chống vòng lặp phản chiếu. |
| [nongcavn.github.io/samvilla](https://nongcavn.github.io/samvilla/) | Thiết kế trang đặt phòng Sam Villa, đổi thành mẫu dùng chung (`src/page.html`), nội dung lấy từ `villas.config`. |
| [Hono](https://hono.dev) | Router, cùng framework với Worker chính. |

Đã xem nhưng không dùng: `ical.js` (Mozilla, MPL, nặng hơn mức cần), `node-ical` (phụ thuộc Node), QloApps (PHP), `fabiogaliano/reserva` (đặt chỗ theo khung giờ, không theo đêm).

## Cấu trúc

- `../migrations/0002_booking.sql` — bảng `villas`, `prices`, `channels`, `bookings`, `conflicts`.
- `src/ical.ts` — đọc/ghi iCal (RentTools.io).
- `src/availability.ts` — tính đêm, trùng lịch, gộp khoảng, báo giá.
- `src/store.ts` — `createBooking()` ghi đặt phòng có kiểm tra trùng nguyên tử (một câu SQL). Mọi luồng ghi đặt phòng (kể cả trợ lý AI) đi qua đây.
- `src/sync.ts` — nhập iCal từng kênh, đánh dấu hủy khi đơn biến mất, phát hiện trùng; `scheduledSync()` cho cron.
- `src/feed.ts` — feed xuất cho từng kênh (chỉ khoảng ngày, không tên khách).
- `src/routes.ts` — các đường HTTP, xuất `handleBookingRequest(req, env, ctx, auth)`.
- `src/page.html` — trang đặt phòng trực tiếp dùng chung.

## Gắn vào Worker chính

```ts
import { handleBookingRequest, scheduledSync } from "./booking/src";
// trong fetch: các đường /ical/*, /v/*, /api/public/v/*, /api/villas*
return handleBookingRequest(req, env, ctx, auth); // auth = { userId, orgId, role } | null
// trong scheduled (cron "*/15 * * * *"):
const report = await scheduledSync(env); // report[i].conflicts = trùng lịch MỚI để báo chủ villa
```

Wrangler tự nạp `*.html` thành chuỗi, không cần cấu hình thêm.

## Luồng chủ villa

1. Tạo villa (`POST /api/villas`), thêm kênh kèm link iCal của Airbnb/Agoda/Booking (`POST /api/villas/:villa/channels`).
2. API trả `export_url` cho từng kênh: dán link đó vào mục "Nhập lịch" của chính kênh ấy. Kênh X chỉ nhận ngày kín từ các nguồn khác X.
3. Cron 15 phút đồng bộ. Trùng lịch (vd Airbnb và Agoda cùng nhận đêm 8/1) được ghi vào `conflicts` và trả về để báo.
4. Khách vào `/v/<slug>`, chọn ngày, gửi yêu cầu → ngày được giữ `hold_hours` giờ (mặc định 12) và xuất luôn sang các kênh; chủ bấm xác nhận hoặc từ chối.

## Chạy thử

```bash
npm install
npm test        # 53 test: iCal Airbnb/Booking/Agoda, hủy đơn, feed lỗi, chống vòng lặp, 10 khách đặt cùng lúc, phân quyền
npm run dev     # http://localhost:8787/v/sam-riverside (SQLite thay D1, dữ liệu Sam Villa)
```

## Giới hạn đã biết

- iCal của các kênh chỉ cập nhật sau 30 phút đến vài giờ (phía Airbnb/Agoda), nên vẫn có khe nhỏ để trùng lịch; bảng `conflicts` bắt các ca này để chủ villa xử lý.
- Agoda chỉ có iCal với loại chỗ ở nhà/căn hộ (Agoda Homes, YCS > Lịch). Khách sạn trên Agoda cần channel manager.
- Gói Workers miễn phí: 50 lần fetch mỗi lần chạy, nên `scheduledSync` xoay vòng 40 kênh mỗi 15 phút (đủ cho khoảng 13 villa × 3 kênh). Nhiều hơn thì dùng gói trả phí hoặc Queues.
