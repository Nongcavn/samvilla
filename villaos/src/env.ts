export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_NAME: string;
  MAIL_FROM: string;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  RESEND_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  /** "1" khi chạy máy dev: mã OTP được in ra log thay vì gửi email. */
  DEV_LOG_OTP?: string;
}

/** Thông tin người đang đăng nhập, truyền cho mọi module. */
export interface AuthCtx {
  userId: string;
  email: string;
  name: string;
  orgId: string | null;
  role: "owner" | "admin" | "member" | null;
}
