import type { AuthCtx, Env } from "./env";
import { handleBookingRequest as booking, scheduledSync as bookingSync } from "../booking/src";
// @ts-ignore module JS
import { assistantRoute } from "../assistant/route.js";

/**
 * Điểm gắn module của các luồng khác. Mỗi module xuất một handler
 * (req, env, ctx, auth) => Response | null (null = không phải đường của tôi).
 * - booking (booking/): villa, kênh iCal, đặt phòng, trang khách /v/:slug
 * - assistant (assistant/): trợ lý AI giọng nói /api/assistant/*
 */
export type ModuleHandler = (req: Request, env: Env, ctx: ExecutionContext, auth: AuthCtx | null) => Promise<Response | null>;

export const handleBookingRequest: ModuleHandler = async (req, env, ctx, auth) => booking(req, env as any, ctx, auth as any);
export const handleAssistantRequest: ModuleHandler = (req, env, ctx, auth) => assistantRoute(req, env, ctx, auth);
export async function scheduledSync(env: Env): Promise<void> {
  const r: any = await bookingSync(env as any);
  if (r?.conflicts?.length) console.log("Trùng lịch mới:", JSON.stringify(r.conflicts));
}
