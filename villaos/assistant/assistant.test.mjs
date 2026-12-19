// Kiểm thử không gọi API thật: Claude giả + SQLite thay D1. Chạy: npm i -D better-sqlite3 && node villaos/assistant/assistant.test.mjs (từ thư mục villaos)
import Database from 'better-sqlite3';
import fs from 'fs';
import assert from 'assert';
import { handleAssistantRequest } from './index.js';
import { d1Store } from './store-d1.js';
import { TOOLS } from './tools.js';

const sq = new Database(':memory:');
sq.exec(`CREATE TABLE villas(id TEXT PRIMARY KEY, org_id TEXT, slug TEXT, name TEXT, feed_token TEXT, timezone TEXT, base_price INT, min_nights INT, hold_hours INT, config TEXT);
CREATE TABLE prices(villa_id TEXT, date TEXT, price INT, PRIMARY KEY(villa_id, date));
CREATE TABLE bookings(id TEXT PRIMARY KEY, villa_id TEXT, source TEXT, status TEXT, check_in TEXT, check_out TEXT, hold_until TEXT, guest_name TEXT, guest_phone TEXT, adults INT, children INT, total INT, note TEXT, ical_uid TEXT, created_at TEXT, updated_at TEXT);`);
sq.exec(fs.readFileSync(new URL('../migrations/0003_assistant.sql', import.meta.url),'utf8'));
sq.exec(`INSERT INTO villas VALUES('v1','org1','sam','Sam Villa Riverside','f','Asia/Ho_Chi_Minh',3500000,1,24,'{"weekendPrice":4500000,"maxGuests":15}');
INSERT INTO villas VALUES('vX','org2','o','Other','f','Asia/Ho_Chi_Minh',1,1,24,'{}');
INSERT INTO bookings VALUES('b1','v1','airbnb','confirmed','2026-12-20','2026-12-22',NULL,'Minh','',8,0,9000000,'',NULL,datetime('now'),datetime('now'));
INSERT INTO bookings VALUES('b2','v1','direct','pending','2027-01-10','2027-01-12','2020-01-01T00:00:00Z','Hết hạn','',2,0,1,'',NULL,datetime('now'),datetime('now'));
INSERT INTO bookings VALUES('bX','vX','airbnb','confirmed','2026-12-20','2026-12-22',NULL,'Secret','',8,0,1,'',NULL,datetime('now'),datetime('now'));`);
for (const d of ['2027-02-05','2027-02-06','2027-02-07','2027-02-08','2027-02-09','2027-02-10']) sq.prepare("INSERT INTO prices VALUES('v1',?,8000000)").run(d);
// D1 shim
const DB = { async batch(st){ for (const x of st) await x.run(); }, prepare(sql){ const st=sq.prepare(sql); let a=[]; return { bind(...x){a=x.map(v=>v===undefined?null:v);return this;}, async all(){return {results: st.reader? st.all(...a):[]};}, async first(){return st.get(...a)||null;}, async run(){const r=st.run(...a);return {meta:{changes:r.changes}};} }; } };

// Scripted fake Claude
let script=[]; const calls=[];
const client={messages:{create: async (p)=>{ calls.push(JSON.parse(JSON.stringify(p))); const f=script.shift(); return f(p);} }};
const tu=(name,input,id='t'+Math.random())=>({type:'tool_use',id,name,input});
const msg=(content,stop)=>({content,stop_reason:stop});
const auth={userId:'u1',orgId:'org1',role:'owner'};
const now=new Date('2026-12-19T13:00:00Z');
const call=async(path,body,a=auth)=>{const r=await handleAssistantRequest(new Request('https://x/api/assistant'+path,{method:'POST',body:JSON.stringify(body)}),{ANTHROPIC_API_KEY:'k',DB},{},a,{client,now});return r.json();};

// 1. view + block calendar in one turn
let seen;
script=[
 p=>msg([{type:'thinking',thinking:'',signature:'s'},tu('xem_dat_phong',{}),tu('kiem_tra_lich_trong',{ngay_den:'2026-12-21',ngay_di:'2026-12-23'})],'tool_use'),
 p=>{seen=p.messages.at(-1).content; return msg([tu('khoa_lich',{ngay_den:'2026-12-24',ngay_di:'2026-12-26',ly_do:'sửa hồ bơi'})],'tool_use');},
 p=>msg([{type:'text',text:'Em đã khóa lịch 24 đến 26.'}],'end_turn')];
let r=await call('/chat',{text:'khóa lịch 24-26'});
console.log('1', r);
const res0=JSON.parse(seen[0].content); assert.equal(res0.so_don,2); assert.equal(res0.don[0].khach,'Minh');
assert.equal(JSON.parse(seen[1].content).con_trong,false);
assert(calls[0].messages[0].content[0].text.includes('2026-12-19'));
assert.equal(calls[0].model,'claude-haiku-5-5');
assert.equal(sq.prepare("select count(*) c from bookings where source='block' and status='confirmed'").get().c,1);
const conv=r.conversationId;

// 2. quote + add booking needs confirm
script=[
 p=>msg([tu('bao_gia',{ngay_den:'2027-02-04',ngay_di:'2027-02-07',so_khach:10})],'tool_use'),
 p=>{seen=JSON.parse(p.messages.at(-1).content[0].content); return msg([tu('them_dat_phong',{ten_khach:'Lan',ngay_den:'2027-02-04',ngay_di:'2027-02-07',so_khach:10})],'tool_use');},
 p=>msg([{type:'text',text:'Anh bấm Xác nhận nhé.'}],'end_turn')];
r=await call('/chat',{conversationId:conv,text:'Lan đặt 4-7/2'});
console.log('2', r, seen.tong, seen.tung_dem.map(n=>n.loai));
assert.equal(seen.tong, 3500000+8000000+8000000); // 4/2 Thursday normal, 5,6 Tết
assert.equal(r.actions.length,1);
assert.equal(sq.prepare("select count(*) c from bookings where guest_name='Lan'").get().c,0);
// other org cannot confirm
let c=await call('/confirm',{actionId:r.actions[0].id},{userId:'u9',orgId:'org2'}); assert.equal(c.ok,false);
c=await call('/confirm',{actionId:r.actions[0].id}); console.log('confirm',c); assert(c.ok);
c=await call('/confirm',{actionId:r.actions[0].id}); assert.equal(c.ok,false); // double click
assert.equal(sq.prepare("select total t from bookings where guest_name='Lan'").get().t,19500000);

// 3. next turn reports decision; cancel booking b1 flow -> skip
script=[
 p=>{seen=p.messages.at(-1).content[0].text; return msg([tu('huy_dat_phong',{ma:'b1'}), tu('huy_dat_phong',{ma:'bX'})],'tool_use');},
 p=>{seen2=p.messages.at(-1).content; return msg([{type:'text',text:'ok'}],'end_turn');}];
let seen2;
r=await call('/chat',{conversationId:conv,text:'hủy đơn Minh'});
console.log('3', seen, r, seen2[1]);
assert(seen.includes('ĐÃ LÀM')); assert(seen2[1].is_error); // other org booking invisible
c=await call('/cancel',{actionId:r.actions[0].id}); assert(c.ok);
assert.equal(sq.prepare("select status from bookings where id='b1'").get().status,'confirmed');

// 4. report + price change + draft
script=[
 p=>msg([tu('bao_cao',{tu_ngay:'2026-12-01',den_ngay:'2027-01-01'}),tu('doi_gia',{loai:'cuoi_tuan',gia:5000000}),tu('luu_ban_nhap',{loai:'post',kenh:'facebook',noi_dung:'Tết này về Sam Villa...'})],'tool_use'),
 p=>{seen=p.messages.at(-1).content; return msg([{type:'text',text:'xong'}],'end_turn');}];
r=await call('/chat',{conversationId:conv,text:'báo cáo tháng 12, giá cuối tuần 5 triệu, viết bài tết'});
console.log('4', JSON.parse(seen[0].content), seen[1].content, r.actions);
c=await call('/confirm',{actionId:r.actions[0].id}); assert(c.ok);
assert.equal(sq.prepare("select json_extract(config,'$.weekendPrice') w from villas where id='v1'").get().w,5000000);
assert.equal(sq.prepare("select count(*) c from assistant_drafts").get().c,1);
// conversation saved append-only, history replayed with thinking block
const saved=JSON.parse(sq.prepare('select messages_json m from assistant_conversations').get().m);
assert.equal(saved[1].content[0].type,'thinking');
console.log('turns', sq.prepare('select turns from assistant_conversations').get(), 'msgs', saved.length);
// overlap refused for block
script=[p=>msg([tu('khoa_lich',{ngay_den:'2026-12-21',ngay_di:'2026-12-22'})],'tool_use'), p=>{seen=p.messages.at(-1).content[0];return msg([{type:'text',text:'x'}],'end_turn');}];
await call('/chat',{conversationId:conv,text:'khóa 21'}); assert(seen.is_error); console.log('5', seen.content);
console.log('ALL OK, tools:', TOOLS.length);
