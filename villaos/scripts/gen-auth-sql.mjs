// Sinh SQL bảng của Better Auth (sqlite) để đưa vào migrations/0001_auth.sql
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { emailOTP, organization } from "better-auth/plugins";
import { getMigrations } from "better-auth/db/migration";
const auth = { options: { database: new DatabaseSync(":memory:"), secret: "x".repeat(32), rateLimit: { enabled: true, storage: "database" },
  plugins: [emailOTP({ async sendVerificationOTP() {} }), organization()] } };
const { compileMigrations } = await getMigrations(auth.options);
console.log(await compileMigrations());
