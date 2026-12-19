# VillaOS – nội dung hỏi đáp cho chủ villa mới

`onboarding.json` là nội dung dùng chung cho mọi màn hình hỏi đáp (trang thử, web app, trợ lý giọng nói).

- `groups`: 6 nhóm (Pháp lý, Villa, Giá, Kênh bán, Vận hành, Tài chính).
- `items`: 34 mục. Mỗi mục có câu hỏi `q`, lý do `why`, ô lưu hồ sơ `f`, hướng dẫn `how` (steps, where, papers, time, cost), ví dụ Sam Villa `sam`, mẫu soạn sẵn `tpl`, căn cứ `src`.
- `level`: `kiem-chung` là đã đối chiếu văn bản ngày `checked`; `tham-khao` là số liệu kinh nghiệm.

Sửa nội dung thì sửa file này, tăng `version` và `updated`.

Có tận dụng: [vbc-official/fnb-hotel-homestay-legal-setup](https://github.com/vbc-official/fnb-hotel-homestay-legal-setup) (MIT).
