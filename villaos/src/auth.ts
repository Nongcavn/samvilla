import { betterAuth } from "better-auth";
import { emailOTP, organization } from "better-auth/plugins";
import type { Env } from "./env";
import { sendMail } from "./mail";

/**
 * Xác thực dựa trên Better Auth (MIT) — cách gắn vào Workers + D1 học theo
 * ví dụ Hono của zpg6/better-auth-cloudflare (MIT).
 * - Đăng nhập bằng mã 6 số gửi qua email (không mật khẩu), hoặc Google.
 * - Plugin organization: mỗi chủ villa là một "doanh nghiệp"; nhân viên là thành viên.
 */
export function createAuth(env: Env, baseURL: string) {
  const google =
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, prompt: "select_account" as const } }
      : undefined;
  return betterAuth({
    appName: env.APP_NAME,
    baseURL: env.BETTER_AUTH_URL || baseURL,
    secret: env.BETTER_AUTH_SECRET,
    database: env.DB,
    socialProviders: google,
    session: { expiresIn: 60 * 60 * 24 * 60, updateAge: 60 * 60 * 24 },
    rateLimit: { enabled: true, storage: "database" },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 10 * 60,
        async sendVerificationOTP({ email, otp }) {
          const text = `Mã đăng nhập ${env.APP_NAME} của bạn là ${otp}. Mã có hiệu lực 10 phút. Nếu bạn không yêu cầu, hãy bỏ qua thư này.`;
          await sendMail(env, email, `${otp} là mã đăng nhập ${env.APP_NAME}`,
            `<p>Mã đăng nhập ${env.APP_NAME} của bạn:</p><p style="font-size:28px;font-weight:700;letter-spacing:4px">${otp}</p><p>Mã có hiệu lực 10 phút.</p>`, text);
        },
      }),
      organization({
        allowUserToCreateOrganization: true,
        creatorRole: "owner",
        async sendInvitationEmail({ email, organization: org, inviter, id }) {
          const link = `${env.BETTER_AUTH_URL || baseURL}/#moi=${id}`;
          await sendMail(env, email, `${inviter.user.name || inviter.user.email} mời bạn vào ${org.name}`,
            `<p>${inviter.user.email} mời bạn cùng quản lý <b>${org.name}</b> trên ${env.APP_NAME}.</p><p><a href="${link}">Nhận lời mời</a></p>`,
            `${inviter.user.email} mời bạn cùng quản lý ${org.name}. Mở: ${link}`);
        },
      }),
    ],
  });
}
export type Auth = ReturnType<typeof createAuth>;
