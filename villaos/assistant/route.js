// Điểm gắn vào app: dùng hàm ghi đặt phòng của module lịch-đặt phòng (kiểm tra trùng nguyên tử).
//   import { assistantRoute } from './assistant/route.js';
//   app.all('/api/assistant/*', (c) => assistantRoute(c.req.raw, c.env, c.executionCtx, c.get('auth')));
import { createBooking, findClashes } from '../booking/src/index.ts';
import { handleAssistantRequest } from './index.js';

export const assistantRoute = (req, env, ctx, auth) =>
  handleAssistantRequest(req, env, ctx, auth, { booking: { createBooking, findClashes } });
