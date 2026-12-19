// Kiểu dữ liệu dùng chung của bộ phận Lịch và Đặt phòng.

/** Chỉ phần D1 mà module này dùng, để test được bằng SQLite thường. */
export interface D1Like {
  prepare(sql: string): D1Stmt;
  batch(stmts: D1Stmt[]): Promise<unknown[]>;
}
export interface D1Stmt {
  bind(...values: unknown[]): D1Stmt;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}

export interface BookingEnv {
  DB: D1Like;
  /** Địa chỉ gốc công khai, vd https://villaos.app — dùng để tạo link iCal xuất. Không có thì lấy theo request. */
  PUBLIC_BASE_URL?: string;
}

/** Do Worker chính (luồng nền tảng) truyền vào sau khi xác thực Better Auth. null = khách công khai. */
export type Auth = { userId: string; orgId: string; role: string } | null;

export type Lang = "vi" | "en";
export type L10n = { vi: string; en?: string };

/** Mọi thứ hiển thị trên trang đặt phòng của một villa. Lưu ở villas.config (JSON). */
export interface VillaConfig {
  lead?: L10n;
  facts?: { vi: string[]; en?: string[] };
  address?: string;
  heroPhoto?: string;
  photos?: { src: string; vi: string; en?: string }[];
  contact?: { zalo?: string; whatsapp?: string; phone?: string; email?: string };
  policies?: { vi: [string, string[]][]; en?: [string, string[]][] };
  standardAdults?: number;
  standardChildren?: number;
  childAgeLimit?: number;
  maxGuests?: number;
  extraGuestFee?: number;
  weekendPrice?: number; // giá đêm thứ Sáu, thứ Bảy
  depositRate?: number;
  checkInTime?: string;
  checkOutTime?: string;
  brandColor?: string;
}

export interface VillaRow {
  id: string;
  org_id: string;
  slug: string;
  name: string;
  feed_token: string;
  timezone: string;
  base_price: number;
  min_nights: number;
  hold_hours: number;
  config: string;
}

export interface ChannelRow {
  id: string;
  villa_id: string;
  kind: string;
  label: string;
  import_url: string | null;
  last_sync_at: string | null;
  last_status: string | null;
  last_count: number | null;
}

export interface BookingRow {
  id: string;
  villa_id: string;
  source: string;
  status: "confirmed" | "pending" | "cancelled" | "declined";
  check_in: string;
  check_out: string;
  hold_until: string | null;
  guest_name: string | null;
  guest_phone: string | null;
  adults: number | null;
  children: number | null;
  total: number | null;
  note: string | null;
  ical_uid: string | null;
  created_at?: string;
  updated_at?: string;
}
