// Trợ lý AI cho chủ villa – module cho /api/assistant/*
// Gắn vào app: handleAssistantRequest(req, env, ctx, auth), auth = { userId, orgId, role } đã kiểm.
//
//   POST /api/assistant/chat     { conversationId?, text }        -> { conversationId, reply, actions: [{id, summary}] }
//   POST /api/assistant/confirm  { actionId }                     -> { ok, result }
//   POST /api/assistant/cancel   { actionId }                     -> { ok }
//
// Giọng nói: trình duyệt tự nhận giọng (Web Speech API, vi-VN) và đọc to (speechSynthesis),
// nên máy chủ chỉ nhận/trả chữ – không tốn thêm tiền dịch vụ giọng nói.

import Anthropic from '@anthropic-ai/sdk';
import { d1Store } from './store-d1.js';
import { TOOL_MAP, apiTools, ToolError } from './tools.js';

const DEFAULT_MODEL = 'claude-haiku-5-5'; // rẻ nhất; đổi bằng biến môi trường ASSISTANT_MODEL
const MAX_STEPS = 8;          // số vòng gọi công cụ tối đa mỗi câu lệnh
const MAX_TURNS = 40;         // quá số lượt này thì mở hội thoại mới (giữ chi phí thấp)
const TZ = 'Asia/Ho_Chi_Minh';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

function todayVN(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long' })
    .formatToParts(now).map((x) => [x.type, x.value]));
  return { iso: `${p.year}-${p.month}-${p.day}`, weekday: p.weekday };
}
const WEEKDAY_VI = { Monday: 'Thứ Hai', Tuesday: 'Thứ Ba', Wednesday: 'Thứ Tư', Thursday: 'Thứ Năm', Friday: 'Thứ Sáu', Saturday: 'Thứ Bảy', Sunday: 'Chủ Nhật' };

// Phần cố định (được cache) – không chèn ngày giờ hay dữ liệu thay đổi vào đây.
const SYSTEM = `Bạn là trợ lý vận hành của chủ villa cho thuê ở Việt Nam, trong ứng dụng VillaOS. Chủ villa ra lệnh bằng giọng nói hoặc gõ chữ; câu lệnh có thể sai chính tả do nhận giọng nói, hãy đoán ý hợp lý nhất.

Cách làm việc:
- Mọi số liệu (lịch, đơn, giá, doanh thu) phải lấy bằng công cụ. Không bịa.
- Tự làm luôn những việc xem và việc nội bộ (khóa lịch, ghi chú, lưu bản nháp). Không hỏi lại khi đã đủ thông tin.
- Việc liên quan tiền, hủy đơn, đổi giá: gọi công cụ tương ứng; hệ thống sẽ hiện nút "Xác nhận" cho chủ bấm. Khi đó nói ngắn gọn việc sẽ làm và nhắc chủ bấm Xác nhận. Không nói là đã làm xong.
- Thiếu thông tin bắt buộc (ví dụ tên khách, ngày) thì hỏi đúng một câu ngắn.
- Ngày: hiểu "mai", "cuối tuần này", "thứ Bảy tới", "Tết", "30/4" theo ngày hôm nay được cho ở đầu mỗi lệnh. Một đêm = ngày đến tới ngày hôm sau. "Từ 20 đến 22" nghĩa là đến ngày 20, trả phòng ngày 22.
- Viết bài đăng, mô tả listing, tin trả lời khách: viết hoàn chỉnh, hấp dẫn, đúng kênh (Facebook dài vừa, có emoji vừa phải; Zalo ngắn; tin khách lịch sự, đúng ngôn ngữ của khách), lấy giá và thông tin thật bằng công cụ, rồi gọi luu_ban_nhap. Bạn KHÔNG đăng hay gửi được ra ngoài: nói rõ là đã lưu bản nháp để chủ sao chép.
- Bạn không truy cập được Airbnb/Agoda/Booking. Khi khóa lịch, thêm, hủy đơn hay đổi giá, nhắc chủ làm tương ứng trên các kênh đó.

Cách trả lời (câu trả lời sẽ được đọc to):
- Tiếng Việt, xưng "em", gọi chủ là "anh/chị". Ngắn: 1 đến 3 câu. Không dùng markdown, bảng, dấu sao, gạch đầu dòng.
- Đọc ngày kiểu "thứ Sáu 20 tháng 12", tiền kiểu "3 triệu 500 nghìn".
- Khi vừa viết bài hoặc tin nhắn, chỉ tóm tắt một câu; toàn văn đã nằm trong bản nháp.`;

function makeClient(env) {
  return new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
}

/** Một lượt hội thoại: gọi Claude, chạy công cụ, lặp tới khi Claude trả lời xong. */
export async function runTurn({ client, model, store, auth, conversation, text, now }) {
  const day = todayVN(now);
  const ctx = { store, orgId: auth.orgId, userId: auth.userId, today: day.iso };
  const messages = conversation.messages;

  // Báo cho AI kết quả các nút chủ đã bấm từ lượt trước.
  const decided = await store.takeUnreported(auth.orgId, conversation.id);
  const head = `[Hôm nay: ${WEEKDAY_VI[day.weekday] || day.weekday}, ${day.iso}]` +
    (decided.length ? '\n[Chủ villa đã xử lý các yêu cầu xác nhận: ' + decided.map((a) => `"${a.summary}" → ${a.status === 'done' ? 'ĐÃ LÀM: ' + (a.result || '') : a.status === 'cancelled' ? 'chủ BỎ QUA' : 'LỖI: ' + (a.result || '')}`).join('; ') + ']' : '');
  messages.push({ role: 'user', content: [{ type: 'text', text: head }, { type: 'text', text: String(text).slice(0, 4000) }] });

  const actions = [];
  let reply = '';
  for (let step = 0; step < MAX_STEPS; step++) {
    const res = await client.messages.create({
      model,
      max_tokens: 4000,
      system: SYSTEM,
      tools: apiTools(),
      messages,
      output_config: { effort: 'medium' },
      cache_control: { type: 'ephemeral' },
    });
    messages.push({ role: 'assistant', content: res.content }); // giữ nguyên mọi khối (kể cả thinking)
    const said = res.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ').trim();
    if (said) reply = said;

    if (res.stop_reason === 'refusal') { reply = 'Xin lỗi anh/chị, em không xử lý được yêu cầu này.'; break; }
    if (res.stop_reason !== 'tool_use') break; // end_turn, max_tokens, ...

    const results = [];
    for (const block of res.content.filter((b) => b.type === 'tool_use')) {
      results.push(await execTool(ctx, conversation.id, block, actions));
    }
    messages.push({ role: 'user', content: results });
  }
  if (!reply) reply = actions.length ? 'Anh/chị bấm Xác nhận để em thực hiện.' : 'Em đã xong.';
  return { reply, actions };
}

async function execTool(ctx, conversationId, block, actions) {
  const tool = TOOL_MAP[block.name];
  const out = (content, isError) => ({ type: 'tool_result', tool_use_id: block.id, content: typeof content === 'string' ? content : JSON.stringify(content), ...(isError ? { is_error: true } : {}) });
  if (!tool) return out('Không có công cụ ' + block.name, true);
  try {
    if (!tool.confirm) return out(await tool.run(ctx, block.input || {}));
    const { input, summary } = await tool.prepare(ctx, block.input || {});
    const id = await ctx.store.createAction(ctx.orgId, { conversation_id: conversationId, user_id: ctx.userId, tool: tool.name, input, summary });
    actions.push({ id, summary });
    return out({ trang_thai: 'CHỜ CHỦ VILLA BẤM XÁC NHẬN – chưa thực hiện', noi_dung: summary });
  } catch (e) {
    if (e instanceof ToolError) return out(e.message, true);
    console.error('assistant tool', block.name, e);
    return out('Lỗi hệ thống khi chạy ' + block.name, true);
  }
}

export async function confirmAction({ store, auth, actionId, now }) {
  const a = await store.getAction(auth.orgId, actionId);
  if (!a || a.user_id !== auth.userId) return { ok: false, error: 'Không tìm thấy yêu cầu.' };
  if (!(await store.claimAction(auth.orgId, actionId, auth.userId))) return { ok: false, error: 'Yêu cầu này đã được xử lý.' };
  const tool = TOOL_MAP[a.tool];
  const ctx = { store, orgId: auth.orgId, userId: auth.userId, today: todayVN(now).iso };
  try {
    const result = await tool.run(ctx, JSON.parse(a.input_json));
    await store.finishAction(auth.orgId, actionId, 'done', result);
    return { ok: true, result };
  } catch (e) {
    const msg = e instanceof ToolError ? e.message : 'Lỗi hệ thống.';
    if (!(e instanceof ToolError)) console.error('assistant confirm', a.tool, e);
    await store.finishAction(auth.orgId, actionId, 'failed', msg);
    return { ok: false, error: msg };
  }
}

export async function handleAssistantRequest(req, env, ctx, auth, deps = {}) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/assistant/, '');
  const store = deps.store || d1Store(env.DB, deps.booking);
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  let body;
  try { body = await req.json(); } catch { return json({ error: 'JSON không hợp lệ' }, 400); }

  if (path === '/chat') {
    const text = String(body.text || '').trim();
    if (!text) return json({ error: 'Thiếu nội dung' }, 400);
    if (!env.ANTHROPIC_API_KEY && !deps.client) return json({ error: 'Chưa cấu hình khóa API Claude' }, 500);

    let row = body.conversationId ? await store.getConversation(auth.orgId, auth.userId, body.conversationId) : null;
    if (row && row.turns >= MAX_TURNS) row = null;
    const id = row ? row.id : await store.createConversation(auth.orgId, auth.userId);
    const conversation = { id, messages: row ? JSON.parse(row.messages_json) : [] };
    try {
      const out = await runTurn({ client: deps.client || makeClient(env), model: env.ASSISTANT_MODEL || DEFAULT_MODEL, store, auth, conversation, text, now: deps.now });
      await store.saveConversation(auth.orgId, id, conversation.messages, (row ? row.turns : 0) + 1);
      return json({ conversationId: id, ...out });
    } catch (e) {
      console.error('assistant chat', e);
      const busy = e && (e.status === 429 || e.status === 529);
      return json({ conversationId: row ? id : null, error: busy ? 'Hệ thống AI đang bận, anh/chị thử lại sau ít phút.' : 'Trợ lý gặp lỗi, anh/chị thử lại.' }, 502);
    }
  }
  if (path === '/confirm') return json(await confirmAction({ store, auth, actionId: String(body.actionId || ''), now: deps.now }));
  if (path === '/cancel') {
    const id = String(body.actionId || '');
    if (!(await store.claimAction(auth.orgId, id, auth.userId))) return json({ ok: false, error: 'Yêu cầu này đã được xử lý.' });
    await store.finishAction(auth.orgId, id, 'cancelled', null);
    return json({ ok: true });
  }
  return json({ error: 'Not found' }, 404);
}
