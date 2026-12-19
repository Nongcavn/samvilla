// Công cụ của trợ lý. Mỗi công cụ: định nghĩa gửi cho Claude + hàm chạy.
// confirm: true  -> không chạy ngay; tạo "hành động chờ xác nhận", chủ villa bấm một chạm mới chạy.
// Quy tắc: việc liên quan tiền, hủy đơn, đổi giá, đăng công khai luôn confirm: true.

import { STATUS } from './store-d1.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const vnd = (n) => (n == null || n === '' ? '?' : Number(n).toLocaleString('vi-VN') + 'đ');
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const nightsBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const SOURCE_VI = { airbnb: 'Airbnb', agoda: 'Agoda', booking: 'Booking.com', direct: 'trực tiếp', block: 'khóa lịch' };
const STATUS_VI = { pending: 'chờ cọc', confirmed: 'đã xác nhận', cancelled: 'đã hủy', declined: 'đã từ chối', blocked: 'khóa lịch' };
const srcVi = (s) => SOURCE_VI[s] || SOURCE_VI[String(s || '').split('-')[0]] || s;

class ToolError extends Error {}
const fail = (m) => { throw new ToolError(m); };

function checkRange(a, b) {
  if (!DATE.test(a || '') || !DATE.test(b || '')) fail('Ngày phải có dạng YYYY-MM-DD.');
  if (b <= a) fail('Ngày đi phải sau ngày đến.');
  if (nightsBetween(a, b) > 366) fail('Khoảng ngày quá dài.');
}

async function resolveVilla(ctx, villaId) {
  const villas = await ctx.store.listVillas(ctx.orgId);
  if (!villas.length) fail('Chủ villa chưa tạo villa nào trong hệ thống.');
  if (villaId) {
    const v = villas.find((x) => x.id === villaId || x.name.toLowerCase() === String(villaId).toLowerCase());
    if (!v) fail('Không có villa "' + villaId + '". Các villa: ' + villas.map((x) => x.name + ' (' + x.id + ')').join(', '));
    return v;
  }
  if (villas.length > 1) fail('Có nhiều villa, cần nói rõ villa nào: ' + villas.map((x) => x.name + ' (' + x.id + ')').join(', '));
  return villas[0];
}

async function quote(ctx, villa, a, b) {
  const special = await ctx.store.listSpecialPrices(ctx.orgId, villa.id, a, b);
  const nights = [];
  for (let d = a; d < b; d = addDays(d, 1)) {
    const sp = special.find((p) => d >= p.date_from && d <= p.date_to);
    const wd = new Date(d + 'T00:00:00Z').getUTCDay();
    const weekend = wd === 5 || wd === 6; // tối thứ Sáu, thứ Bảy
    const price = sp ? sp.price : (weekend ? (villa.weekend_price || villa.base_price) : villa.base_price);
    nights.push({ ngay: d, gia: price, loai: sp ? 'giá riêng' : (weekend ? 'cuối tuần' : 'ngày thường') });
  }
  return { nights, total: nights.reduce((s, n) => s + Number(n.gia || 0), 0) };
}

async function findBooking(ctx, ma) {
  const b = await ctx.store.getBooking(ctx.orgId, ma);
  if (!b) fail('Không tìm thấy đơn mã ' + ma + '. Dùng xem_dat_phong để lấy đúng mã.');
  return b;
}

const brief = (b) => ({
  ma: b.id, villa: b.villa_name, nguon: srcVi(b.source), khach: b.guest_name, sdt: b.guest_phone || undefined,
  den: b.check_in, di: b.check_out, dem: nightsBetween(b.check_in, b.check_out), so_khach: b.guests,
  tong_tien: b.total_amount, thuc_nhan: b.net_amount, trang_thai: STATUS_VI[b.status] || b.status, ghi_chu: b.notes || undefined,
});

const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const S = (description, extra) => ({ type: 'string', description, ...extra });
const N = (description) => ({ type: 'integer', description });
const VILLA = S('Mã hoặc tên villa. Bỏ trống nếu chủ chỉ có một villa.');

export const TOOLS = [
  /* ================= Xem (chạy ngay) ================= */
  {
    name: 'danh_sach_villa',
    description: 'Liệt kê các villa của chủ: mã, tên, giá ngày thường, giá cuối tuần, số đêm tối thiểu, sức chứa.',
    input_schema: obj({}),
    run: async (ctx) => ({ villas: await ctx.store.listVillas(ctx.orgId) }),
  },
  {
    name: 'xem_dat_phong',
    description: 'Xem các đơn đặt phòng và khóa lịch giao với khoảng ngày (mặc định từ hôm nay đến 60 ngày tới). Dùng khi chủ hỏi lịch, khách sắp đến, ai đang ở, tìm mã đơn.',
    input_schema: obj({
      tu_ngay: S('YYYY-MM-DD'), den_ngay: S('YYYY-MM-DD'), villa: VILLA,
      trang_thai: S('Lọc trạng thái', { enum: ['pending', 'confirmed', 'cancelled', 'blocked'] }),
    }),
    run: async (ctx, i) => {
      const from = i.tu_ngay || ctx.today, to = i.den_ngay || addDays(from, 60);
      const villa = i.villa ? await resolveVilla(ctx, i.villa) : null;
      const rows = await ctx.store.listBookings(ctx.orgId, { villaId: villa && villa.id, from, to, status: i.trang_thai });
      return { tu: from, den: to, so_don: rows.length, don: rows.map(brief) };
    },
  },
  {
    name: 'kiem_tra_lich_trong',
    description: 'Kiểm tra villa còn trống trong khoảng ngày không (ngày đi là ngày trả phòng, không tính đêm đó).',
    input_schema: obj({ ngay_den: S('YYYY-MM-DD'), ngay_di: S('YYYY-MM-DD'), villa: VILLA }, ['ngay_den', 'ngay_di']),
    run: async (ctx, i) => {
      checkRange(i.ngay_den, i.ngay_di);
      const v = await resolveVilla(ctx, i.villa);
      const clash = await ctx.store.overlapping(ctx.orgId, v.id, i.ngay_den, i.ngay_di);
      return { villa: v.name, con_trong: clash.length === 0, bi_trung: clash.map((b) => ({ ma: b.id, khach: b.guest_name, den: b.check_in, di: b.check_out, trang_thai: STATUS_VI[b.status] })) };
    },
  },
  {
    name: 'bao_gia',
    description: 'Tính giá thuê cho khoảng ngày theo bảng giá của villa (ngày thường, cuối tuần, dịp đặc biệt), kèm kiểm tra còn trống và số đêm tối thiểu.',
    input_schema: obj({ ngay_den: S('YYYY-MM-DD'), ngay_di: S('YYYY-MM-DD'), so_khach: N('Số khách'), villa: VILLA }, ['ngay_den', 'ngay_di']),
    run: async (ctx, i) => {
      checkRange(i.ngay_den, i.ngay_di);
      const v = await resolveVilla(ctx, i.villa);
      const q = await quote(ctx, v, i.ngay_den, i.ngay_di);
      const clash = await ctx.store.overlapping(ctx.orgId, v.id, i.ngay_den, i.ngay_di);
      const notes = [];
      if (v.min_nights && q.nights.length < v.min_nights) notes.push('Dưới số đêm tối thiểu (' + v.min_nights + ').');
      if (v.max_guests && i.so_khach && i.so_khach > v.max_guests) notes.push('Vượt sức chứa ' + v.max_guests + ' khách.');
      if (clash.length) notes.push('Khoảng ngày này đã có đơn/khóa lịch.');
      return { villa: v.name, so_dem: q.nights.length, tong: q.total, tong_chu: vnd(q.total), tung_dem: q.nights, con_trong: !clash.length, luu_y: notes };
    },
  },
  {
    name: 'bao_cao',
    description: 'Báo cáo kinh doanh trong khoảng ngày: số đêm đã bán, công suất phòng, doanh thu theo kênh, số đơn hủy.',
    input_schema: obj({ tu_ngay: S('YYYY-MM-DD'), den_ngay: S('YYYY-MM-DD (không tính ngày này)'), villa: VILLA }, ['tu_ngay', 'den_ngay']),
    run: async (ctx, i) => {
      checkRange(i.tu_ngay, i.den_ngay);
      const villa = i.villa ? await resolveVilla(ctx, i.villa) : null;
      const villas = villa ? [villa] : await ctx.store.listVillas(ctx.orgId);
      const rows = await ctx.store.listBookings(ctx.orgId, { villaId: villa && villa.id, from: i.tu_ngay, to: i.den_ngay });
      const span = nightsBetween(i.tu_ngay, i.den_ngay);
      const byChannel = {}; let sold = 0, revenue = 0, cancelled = 0, blocked = 0, pending = 0;
      for (const b of rows) {
        if (b.status === STATUS.CANCELLED || b.status === 'declined') { cancelled++; continue; }
        if (b.status === STATUS.PENDING) { pending++; continue; }
        const a = b.check_in > i.tu_ngay ? b.check_in : i.tu_ngay, z = b.check_out < i.den_ngay ? b.check_out : i.den_ngay;
        const n = Math.max(0, nightsBetween(a, z));
        if (b.status === STATUS.BLOCKED) { blocked += n; continue; }
        const total = nightsBetween(b.check_in, b.check_out) || 1;
        const money = Math.round(Number(b.total_amount || 0) * n / total); // chia theo số đêm nằm trong kỳ
        sold += n; revenue += money;
        const k = srcVi(b.source);
        byChannel[k] = byChannel[k] || { don: 0, dem: 0, tien: 0 };
        byChannel[k].don++; byChannel[k].dem += n; byChannel[k].tien += money;
      }
      const capacity = span * villas.length;
      return {
        ky: i.tu_ngay + ' → ' + i.den_ngay, dem_da_ban: sold, dem_khoa: blocked, cong_suat: capacity ? Math.round(sold * 100 / capacity) + '%' : '?',
        doanh_thu: revenue, doanh_thu_chu: vnd(revenue), theo_kenh: byChannel, don_huy: cancelled, don_cho_coc_chua_tinh: pending,
        ghi_chu: 'Doanh thu là tổng tiền đơn (chưa trừ hoa hồng kênh), chia theo số đêm nằm trong kỳ. Đơn OTA thiếu tiền thì tính 0.',
      };
    },
  },
  {
    name: 'xem_ban_nhap',
    description: 'Xem các bản nháp đã lưu (bài đăng, tin trả lời khách, mô tả listing).',
    input_schema: obj({ loai: S('Loại', { enum: ['post', 'guest_reply', 'listing'] }) }),
    run: async (ctx, i) => ({ ban_nhap: await ctx.store.listDrafts(ctx.orgId, i.loai) }),
  },

  /* ================= Làm ngay (nội bộ, làm lại được) ================= */
  {
    name: 'khoa_lich',
    description: 'Khóa lịch villa (chủ dùng riêng, sửa chữa, giữ chỗ) để trang đặt phòng không nhận khách các ngày đó. Không đụng tới Airbnb/Agoda.',
    input_schema: obj({ ngay_den: S('YYYY-MM-DD, đêm đầu tiên khóa'), ngay_di: S('YYYY-MM-DD, ngày mở lại'), ly_do: S('Lý do'), villa: VILLA }, ['ngay_den', 'ngay_di']),
    run: async (ctx, i) => {
      checkRange(i.ngay_den, i.ngay_di);
      const v = await resolveVilla(ctx, i.villa);
      const clash = await ctx.store.overlapping(ctx.orgId, v.id, i.ngay_den, i.ngay_di);
      if (clash.length) fail('Không khóa được: trùng ' + clash.map((b) => b.id + ' ' + (b.guest_name || STATUS_VI[b.status]) + ' ' + b.check_in + '→' + b.check_out).join('; '));
      const id = await ctx.store.createBooking(ctx.orgId, { villa_id: v.id, source: 'block', guest_name: '', check_in: i.ngay_den, check_out: i.ngay_di, status: STATUS.BLOCKED, notes: i.ly_do || '' });
      if (!id) fail('Không khóa được: lịch vừa có đơn khác.');
      return { ok: true, ma: id, villa: v.name, nhac: 'Nhớ chặn cùng ngày trên Airbnb/Agoda nếu villa đang mở bán ở đó.' };
    },
  },
  {
    name: 'mo_khoa_lich',
    description: 'Bỏ một khóa lịch (chỉ áp dụng cho mục khóa lịch, không phải đơn của khách).',
    input_schema: obj({ ma: S('Mã khóa lịch') }, ['ma']),
    run: async (ctx, i) => {
      const b = await findBooking(ctx, i.ma);
      if (b.status !== STATUS.BLOCKED) fail('Mã này là đơn của khách, không phải khóa lịch. Muốn bỏ đơn thì dùng huy_dat_phong.');
      await ctx.store.updateBooking(ctx.orgId, b.id, { status: STATUS.CANCELLED });
      return { ok: true, da_mo: b.check_in + ' → ' + b.check_out };
    },
  },
  {
    name: 'ghi_chu_dat_phong',
    description: 'Thêm ghi chú vào một đơn (giờ đến, yêu cầu BBQ, đón sân bay...).',
    input_schema: obj({ ma: S('Mã đơn'), ghi_chu: S('Nội dung') }, ['ma', 'ghi_chu']),
    run: async (ctx, i) => {
      const b = await findBooking(ctx, i.ma);
      const notes = (b.notes ? b.notes + '\n' : '') + '[' + ctx.today + '] ' + i.ghi_chu;
      await ctx.store.updateBooking(ctx.orgId, b.id, { notes });
      return { ok: true };
    },
  },
  {
    name: 'luu_ban_nhap',
    description: 'Lưu nội dung bạn vừa viết (bài đăng mạng xã hội, tin trả lời khách, mô tả listing) vào mục Bản nháp để chủ sao chép. Chỉ lưu, KHÔNG đăng hay gửi đi đâu.',
    input_schema: obj({
      loai: S('Loại', { enum: ['post', 'guest_reply', 'listing'] }),
      kenh: S('facebook, zalo, instagram, tiktok, airbnb, agoda, whatsapp...'),
      tieu_de: S('Tiêu đề ngắn'), noi_dung: S('Toàn văn'), villa: VILLA,
    }, ['loai', 'noi_dung']),
    run: async (ctx, i) => {
      const villas = await ctx.store.listVillas(ctx.orgId);
      const v = i.villa ? villas.find((x) => x.id === i.villa || x.name === i.villa) : villas.length === 1 ? villas[0] : null;
      const id = await ctx.store.saveDraft(ctx.orgId, { villa_id: v && v.id, kind: i.loai, channel: i.kenh, title: i.tieu_de, content: i.noi_dung });
      return { ok: true, ma: id };
    },
  },

  /* ================= Cần chủ villa bấm xác nhận ================= */
  {
    name: 'them_dat_phong',
    confirm: true,
    description: 'Tạo đơn đặt phòng mới (khách đặt trực tiếp qua điện thoại/Zalo, hoặc đơn OTA chưa vào hệ thống). Cần chủ bấm xác nhận.',
    input_schema: obj({
      ten_khach: S('Tên khách'), sdt: S('Số điện thoại'), ngay_den: S('YYYY-MM-DD'), ngay_di: S('YYYY-MM-DD'),
      so_khach: N('Số khách'), nguon: S('Kênh', { enum: ['direct', 'airbnb', 'agoda', 'booking'] }),
      tong_tien: N('Tổng tiền khách trả (VND). Bỏ trống thì tính theo bảng giá.'),
      trang_thai: S('pending = chờ cọc, confirmed = đã nhận cọc', { enum: ['pending', 'confirmed'] }), ghi_chu: S('Ghi chú'), villa: VILLA,
    }, ['ten_khach', 'ngay_den', 'ngay_di']),
    prepare: async (ctx, i) => {
      checkRange(i.ngay_den, i.ngay_di);
      const v = await resolveVilla(ctx, i.villa);
      const clash = await ctx.store.overlapping(ctx.orgId, v.id, i.ngay_den, i.ngay_di);
      if (clash.length) fail('Trùng lịch với ' + clash.map((b) => b.id + ' ' + (b.guest_name || 'khóa lịch') + ' ' + b.check_in + '→' + b.check_out).join('; ') + '. Hỏi lại chủ villa.');
      const input = { ...i, villa: v.id, nguon: i.nguon || 'direct', trang_thai: i.trang_thai || 'pending' };
      if (input.tong_tien == null) input.tong_tien = (await quote(ctx, v, i.ngay_den, i.ngay_di)).total;
      return {
        input,
        summary: `Thêm đơn ${srcVi(input.nguon)}: ${i.ten_khach}${i.so_khach ? ', ' + i.so_khach + ' khách' : ''}, ${i.ngay_den} → ${i.ngay_di} (${nightsBetween(i.ngay_den, i.ngay_di)} đêm), ${vnd(input.tong_tien)}, ${STATUS_VI[input.trang_thai]} – ${v.name}`,
      };
    },
    run: async (ctx, i) => {
      const clash = await ctx.store.overlapping(ctx.orgId, i.villa, i.ngay_den, i.ngay_di);
      if (clash.length) fail('Lịch vừa bị chiếm bởi ' + clash.map((b) => b.id).join(', '));
      const id = await ctx.store.createBooking(ctx.orgId, {
        villa_id: i.villa, source: i.nguon, guest_name: i.ten_khach, guest_phone: i.sdt, check_in: i.ngay_den, check_out: i.ngay_di,
        guests: i.so_khach, total_amount: i.tong_tien, status: i.trang_thai, notes: i.ghi_chu,
      });
      if (!id) fail('Lịch vừa bị chiếm, chưa thêm được đơn.');
      return 'Đã thêm đơn ' + id + '.' + (i.nguon === 'direct' ? ' Nhớ chặn ngày này trên Airbnb/Agoda.' : '');
    },
  },
  {
    name: 'xac_nhan_da_coc',
    confirm: true,
    description: 'Đánh dấu đơn đã nhận cọc / đã xác nhận (đổi trạng thái chờ cọc → đã xác nhận), có thể ghi số tiền cọc. Cần chủ bấm xác nhận.',
    input_schema: obj({ ma: S('Mã đơn'), tien_coc: N('Số tiền cọc đã nhận (VND)') }, ['ma']),
    prepare: async (ctx, i) => {
      const b = await findBooking(ctx, i.ma);
      if (b.status !== STATUS.PENDING && b.status !== STATUS.CONFIRMED) fail('Đơn này đang ' + STATUS_VI[b.status] + '.');
      return { input: i, summary: `Xác nhận đã nhận cọc${i.tien_coc ? ' ' + vnd(i.tien_coc) : ''} cho đơn ${b.guest_name} ${b.check_in} → ${b.check_out}` };
    },
    run: async (ctx, i) => {
      const b = await findBooking(ctx, i.ma);
      const notes = i.tien_coc ? (b.notes ? b.notes + '\n' : '') + '[' + ctx.today + '] Đã nhận cọc ' + vnd(i.tien_coc) : b.notes;
      await ctx.store.updateBooking(ctx.orgId, b.id, { status: STATUS.CONFIRMED, notes });
      return 'Đơn ' + b.id + ' đã chuyển sang đã xác nhận.';
    },
  },
  {
    name: 'huy_dat_phong',
    confirm: true,
    description: 'Hủy một đơn đặt phòng của khách. Cần chủ bấm xác nhận.',
    input_schema: obj({ ma: S('Mã đơn'), ly_do: S('Lý do hủy') }, ['ma']),
    prepare: async (ctx, i) => {
      const b = await findBooking(ctx, i.ma);
      if (b.status === STATUS.CANCELLED || b.status === 'declined') fail('Đơn này đã hủy rồi.');
      if (b.status === STATUS.BLOCKED) fail('Đây là khóa lịch, dùng mo_khoa_lich.');
      return { input: i, summary: `HỦY đơn ${srcVi(b.source)} của ${b.guest_name}, ${b.check_in} → ${b.check_out}${i.ly_do ? ' (' + i.ly_do + ')' : ''}` };
    },
    run: async (ctx, i) => {
      const b = await findBooking(ctx, i.ma);
      const notes = (b.notes ? b.notes + '\n' : '') + '[' + ctx.today + '] Hủy' + (i.ly_do ? ': ' + i.ly_do : '');
      await ctx.store.updateBooking(ctx.orgId, b.id, { status: STATUS.CANCELLED, notes });
      return 'Đã hủy đơn ' + b.id + '.' + (b.source !== 'direct' ? ' Đơn OTA thì còn phải hủy trên ' + srcVi(b.source) + '.' : '');
    },
  },
  {
    name: 'doi_gia',
    confirm: true,
    description: 'Đổi giá: giá ngày thường, giá cuối tuần (tối thứ Sáu, thứ Bảy), hoặc đặt giá riêng cho một dịp (lễ, Tết) theo khoảng ngày. Cần chủ bấm xác nhận.',
    input_schema: obj({
      loai: S('Loại giá', { enum: ['thuong', 'cuoi_tuan', 'dip_dac_biet'] }), gia: N('Giá mỗi đêm (VND)'),
      tu_ngay: S('YYYY-MM-DD, chỉ cho dip_dac_biet'), den_ngay: S('YYYY-MM-DD, đêm cuối áp dụng, chỉ cho dip_dac_biet'), ten_dip: S('VD: Tết 2027'), villa: VILLA,
    }, ['loai', 'gia']),
    prepare: async (ctx, i) => {
      if (!(i.gia > 0)) fail('Giá không hợp lệ.');
      const v = await resolveVilla(ctx, i.villa);
      if (i.loai === 'dip_dac_biet') { if (!DATE.test(i.tu_ngay || '') || !DATE.test(i.den_ngay || '') || i.den_ngay < i.tu_ngay) fail('Cần tu_ngay và den_ngay hợp lệ.'); }
      const old = i.loai === 'thuong' ? v.base_price : i.loai === 'cuoi_tuan' ? v.weekend_price : null;
      const what = i.loai === 'thuong' ? 'giá ngày thường' : i.loai === 'cuoi_tuan' ? 'giá cuối tuần' : `giá ${i.ten_dip || 'dịp đặc biệt'} ${i.tu_ngay} → ${i.den_ngay}`;
      return { input: { ...i, villa: v.id }, summary: `Đổi ${what} của ${v.name}${old ? ' từ ' + vnd(old) : ''} thành ${vnd(i.gia)}/đêm` };
    },
    run: async (ctx, i) => {
      if (i.loai === 'dip_dac_biet') { await ctx.store.addSpecialPrice(ctx.orgId, i.villa, i.tu_ngay, i.den_ngay, i.gia, i.ten_dip); return 'Đã đặt giá dịp ' + (i.ten_dip || '') + '.'; }
      await ctx.store.updateBasePrice(ctx.orgId, i.villa, i.loai === 'thuong' ? 'base_price' : 'weekend_price', i.gia);
      return 'Đã đổi giá. Giá trên Airbnb/Agoda cần đổi riêng.';
    },
  },
];

export const TOOL_MAP = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
export const apiTools = () => TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema }));
export { ToolError };
