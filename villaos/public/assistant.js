// <villa-assistant> – khung trợ lý AI giọng nói cho tab "Trợ lý" của VillaOS.
// Dùng: <script type="module" src="/assistant.js"></script> rồi đặt <villa-assistant api="/api/assistant"></villa-assistant>
// Nghe: Web Speech API (vi-VN) có sẵn trong Chrome, Edge, Safari (iPhone/Mac). Đọc to: speechSynthesis.
// Trình duyệt không có nhận giọng (Firefox) thì vẫn gõ chữ được.

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

const CSS = `
:host { display:block; font-family:-apple-system,Segoe UI,Roboto,sans-serif; color:#1d1d1d; --g:#1f4d3a; --gl:#e8f0ec; }
.wrap { display:flex; flex-direction:column; height:100%; min-height:480px; max-width:720px; margin:0 auto; }
.log { flex:1; overflow-y:auto; padding:12px; display:flex; flex-direction:column; gap:10px; }
.msg { max-width:85%; padding:10px 14px; border-radius:16px; line-height:1.45; white-space:pre-wrap; font-size:16px; }
.me { align-self:flex-end; background:var(--g); color:#fff; border-bottom-right-radius:4px; }
.ai { align-self:flex-start; background:#fff; border:1px solid #e3e3de; border-bottom-left-radius:4px; }
.err { align-self:center; color:#b3261e; font-size:14px; }
.act { align-self:stretch; background:#fff8e6; border:1px solid #f0c75e; border-radius:12px; padding:12px; }
.act p { margin:0 0 10px; font-size:15px; }
.act .row { display:flex; gap:8px; }
.act button { flex:1; padding:12px; border-radius:10px; border:none; font-size:16px; font-weight:600; cursor:pointer; }
.ok { background:var(--g); color:#fff; } .no { background:#eee; color:#333; }
.act.done { background:#eef6f0; border-color:#9cc5aa; } .act.cancelled { opacity:.6; } .act.failed { background:#fdecea; border-color:#e9a39b; }
.chips { display:flex; gap:6px; overflow-x:auto; padding:0 12px 8px; }
.chips button { white-space:nowrap; border:1px solid var(--g); background:#fff; color:var(--g); border-radius:999px; padding:6px 12px; font-size:14px; cursor:pointer; }
.bar { display:flex; gap:8px; align-items:center; padding:10px 12px; border-top:1px solid #e3e3de; background:#fafaf7; }
.bar input { flex:1; padding:12px; border:1px solid #ccc; border-radius:24px; font-size:16px; }
.mic { width:64px; height:64px; border-radius:50%; border:none; background:var(--g); color:#fff; font-size:28px; cursor:pointer; flex:none; }
.mic.on { background:#c0392b; animation:p 1.2s infinite; }
@keyframes p { 0%{box-shadow:0 0 0 0 rgba(192,57,43,.5)} 100%{box-shadow:0 0 0 16px rgba(192,57,43,0)} }
.send { border:none; background:var(--gl); color:var(--g); border-radius:20px; padding:10px 14px; font-weight:600; cursor:pointer; }
.hint { font-size:13px; color:#666; text-align:center; padding:2px 12px 0; min-height:18px; }
.top { display:flex; justify-content:space-between; align-items:center; padding:8px 12px; font-size:14px; color:#555; }
.top label { display:flex; gap:6px; align-items:center; cursor:pointer; }
.top button { border:none; background:none; color:var(--g); cursor:pointer; font-size:14px; }
`;

const SUGGEST = [
  'Tuần này có khách nào đến?',
  'Báo giá từ thứ Sáu đến Chủ Nhật tuần sau cho 10 khách',
  'Khóa lịch ngày 24 đến 26 để sửa hồ bơi',
  'Báo cáo doanh thu tháng này',
  'Viết bài Facebook quảng bá dịp Tết',
  'Khách Lan đặt trực tiếp 3 đêm từ 28, 8 người',
];

class VillaAssistant extends HTMLElement {
  connectedCallback() {
    this.api = this.getAttribute('api') || '/api/assistant';
    this.conv = localStorage.getItem('villaos.assistant.conv') || null;
    this.speak = localStorage.getItem('villaos.assistant.speak') !== '0';
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style><div class="wrap">
      <div class="top"><label><input type="checkbox" class="spk"> Đọc to câu trả lời</label><button class="new">Cuộc trò chuyện mới</button></div>
      <div class="log" role="log" aria-live="polite"></div>
      <div class="chips"></div>
      <div class="hint"></div>
      <div class="bar"><input class="txt" placeholder="Nói hoặc gõ lệnh…" enterkeyhint="send"><button class="send">Gửi</button><button class="mic" aria-label="Nói">🎤</button></div>
    </div>`;
    const $ = (s) => root.querySelector(s);
    this.$log = $('.log'); this.$hint = $('.hint'); this.$txt = $('.txt'); this.$mic = $('.mic');
    $('.spk').checked = this.speak;
    $('.spk').addEventListener('change', (e) => { this.speak = e.target.checked; localStorage.setItem('villaos.assistant.speak', this.speak ? '1' : '0'); if (!this.speak) speechSynthesis.cancel(); });
    $('.new').addEventListener('click', () => { this.conv = null; localStorage.removeItem('villaos.assistant.conv'); this.$log.textContent = ''; this.say('ai', 'Em sẵn sàng. Anh/chị cần em làm gì?'); });
    $('.send').addEventListener('click', () => this.submit());
    this.$txt.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.submit(); });
    SUGGEST.forEach((s) => { const b = document.createElement('button'); b.textContent = s; b.addEventListener('click', () => this.send(s)); $('.chips').appendChild(b); });
    if (SR) this.setupMic(); else { this.$mic.style.display = 'none'; this.$hint.textContent = 'Trình duyệt này chưa nghe được giọng nói, anh/chị gõ chữ nhé (Chrome hoặc Safari thì nói được).'; }
    this.say('ai', 'Chào anh/chị. Bấm micro rồi nói lệnh, ví dụ: "Tuần này có khách nào đến?"');
  }

  setupMic() {
    const rec = new SR();
    rec.lang = 'vi-VN'; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
    let finalText = '';
    rec.onresult = (e) => {
      let interim = ''; finalText = '';
      for (const r of e.results) (r.isFinal ? (finalText += r[0].transcript) : (interim += r[0].transcript));
      this.$txt.value = finalText || interim;
    };
    rec.onerror = (e) => {
      this.listening = false; this.$mic.classList.remove('on');
      this.$hint.textContent = e.error === 'not-allowed' ? 'Anh/chị cần cho phép dùng micro trong trình duyệt.' : e.error === 'no-speech' ? 'Em chưa nghe thấy gì, anh/chị bấm micro và nói lại nhé.' : 'Micro gặp lỗi: ' + e.error;
    };
    rec.onend = () => {
      this.listening = false; this.$mic.classList.remove('on');
      const t = (finalText || this.$txt.value).trim();
      if (t && this.$hint.textContent === 'Đang nghe…') { this.$hint.textContent = ''; this.send(t); }
      else if (this.$hint.textContent === 'Đang nghe…') this.$hint.textContent = '';
    };
    this.$mic.addEventListener('click', () => {
      if (this.listening) { rec.stop(); return; }
      speechSynthesis.cancel(); finalText = ''; this.$txt.value = '';
      try { rec.start(); this.listening = true; this.$mic.classList.add('on'); this.$hint.textContent = 'Đang nghe…'; } catch { /* đang chạy */ }
    });
  }

  submit() { const t = this.$txt.value.trim(); if (t) this.send(t); }

  say(kind, text) {
    const d = document.createElement('div');
    d.className = 'msg ' + kind; d.textContent = text;
    this.$log.appendChild(d); this.$log.scrollTop = this.$log.scrollHeight;
    return d;
  }

  talk(text) {
    if (!this.speak || !window.speechSynthesis) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'vi-VN';
    const v = speechSynthesis.getVoices().find((x) => /^vi/i.test(x.lang));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  }

  async post(path, body) {
    const r = await fetch(this.api + path, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok && !data.error) data.error = 'Lỗi ' + r.status;
    return data;
  }

  async send(text) {
    if (this.busy) return;
    this.busy = true; this.$txt.value = '';
    this.say('me', text);
    const wait = this.say('ai', '…');
    try {
      const data = await this.post('/chat', { conversationId: this.conv, text });
      if (data.conversationId) { this.conv = data.conversationId; localStorage.setItem('villaos.assistant.conv', this.conv); }
      if (data.error) { wait.className = 'msg err'; wait.textContent = data.error; return; }
      wait.textContent = data.reply;
      this.talk(data.reply);
      (data.actions || []).forEach((a) => this.actionCard(a));
    } catch {
      wait.className = 'msg err'; wait.textContent = 'Mất kết nối, anh/chị thử lại.';
    } finally { this.busy = false; }
  }

  actionCard(a) {
    const box = document.createElement('div'); box.className = 'act';
    const p = document.createElement('p'); p.textContent = a.summary; box.appendChild(p);
    const row = document.createElement('div'); row.className = 'row';
    const ok = document.createElement('button'); ok.className = 'ok'; ok.textContent = 'Xác nhận';
    const no = document.createElement('button'); no.className = 'no'; no.textContent = 'Bỏ qua';
    row.append(ok, no); box.appendChild(row);
    const finish = (cls, msg) => { box.classList.add(cls); row.remove(); const s = document.createElement('p'); s.textContent = msg; box.appendChild(s); this.talk(msg); };
    ok.addEventListener('click', async () => {
      ok.disabled = no.disabled = true;
      const r = await this.post('/confirm', { actionId: a.id }).catch(() => ({ error: 'Mất kết nối.' }));
      if (r.ok) finish('done', '✓ ' + r.result); else finish('failed', '✗ ' + (r.error || 'Không làm được.'));
    });
    no.addEventListener('click', async () => {
      ok.disabled = no.disabled = true;
      await this.post('/cancel', { actionId: a.id }).catch(() => {});
      finish('cancelled', 'Đã bỏ qua.');
    });
    this.$log.appendChild(box); this.$log.scrollTop = this.$log.scrollHeight;
  }
}

customElements.define('villa-assistant', VillaAssistant);
