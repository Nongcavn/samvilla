import type { Env } from "./env";

/**
 * Gửi email qua Resend (gói miễn phí 3.000 thư/tháng, cần tên miền đã xác minh).
 * Chưa có RESEND_API_KEY thì in ra log (chỉ dùng khi phát triển).
 */
export async function sendMail(env: Env, to: string, subject: string, html: string, text: string) {
  if (!env.RESEND_API_KEY) {
    console.log(`[mail:dev] to=${to} subject=${subject}\n${text}`);
    if (env.DEV_LOG_OTP !== "1") throw new Error("Chưa cấu hình gửi email (RESEND_API_KEY).");
    return;
  }
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM, to, subject, html, text }),
  });
  if (!r.ok) throw new Error(`Gửi email thất bại: ${r.status} ${await r.text()}`);
}
