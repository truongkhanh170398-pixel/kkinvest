// AI Agent của KKINVEST — bộ công cụ mà model TỰ CHỌN để gọi.
//
// Khác với lối cũ: trước đây server đoán trước (tìm 2 mã trong câu hỏi rồi kéo
// sẵn tin + hồ sơ về nhét vào bối cảnh). Đoán thì chỉ đúng với câu hỏi đơn giản
// — hỏi "so KDH với NLG về tồn kho và dòng tiền ngoại 10 phiên" là lối cũ chịu.
//
// Bây giờ: một lượt gọi model NHANH, không stream, chỉ để model nói nó cần gì.
// Model trả về các lời gọi công cụ, server chạy song song rồi nhét kết quả vào
// bối cảnh cho lượt trả lời chính. Đúng một vòng — đủ cho mọi câu hỏi thực tế
// mà vẫn nằm trong trần 60 giây của hàm serverless.
//
// Tệp đặt tên _agent.js: Vercel không biến tệp bắt đầu bằng "_" trong api/
// thành endpoint, nhưng vẫn import được. Nhờ vậy mã nguồn không lộ ra ngoài.

/* ─────────── nguồn dữ liệu riêng của agent ─────────── */

// Số phải viết theo lối Việt (29.912,7) chứ không phải lối Anh (29912.7):
// model chép y nguyên con số trong bối cảnh, nên định dạng sai ở đây là sai
// luôn trong câu trả lời người đọc nhìn thấy.
const co = n => (n == null || !isFinite(n)) ? null : Number(n);
const fm = n => co(n) == null ? '?' : Number(n).toLocaleString('vi-VN', { maximumFractionDigits: 1 });
const vn = n => co(n) == null ? '?' : Number(n).toLocaleString('vi-VN');
const tyN = v => co(v) == null ? null : v / 1e9;
const fmTy = v => fm(tyN(v));
const dau = n => (co(n) != null && n >= 0) ? '+' : '';

async function js(u, ms, hd) {
  try {
    const r = await fetch(u, { headers: hd || {}, signal: AbortSignal.timeout(ms || 9000) });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) { return null; }
}

/* ── báo cáo phân tích AAS đã được AI gạn thành luận điểm ──
   Hai tệp nằm ngay trong bản deploy nên gọi bằng chính địa chỉ của site. */
// Thử tên miền CHÍNH THỨC trước. URL riêng của từng bản deploy (VERCEL_URL)
// thường bị Vercel Authentication chặn, gọi vào chỉ nhận 401 — đo thật: kho báo
// cáo rỗng trên bản live trong khi gọi ở máy thì đầy đủ.
function dsGoc() {
  const h = [];
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) h.push('https://' + process.env.VERCEL_PROJECT_PRODUCTION_URL);
  h.push('https://kkinvest.vercel.app');
  if (process.env.VERCEL_URL) h.push('https://' + process.env.VERCEL_URL);
  return [...new Set(h)];
}
let nhoAAS = null;
async function layAAS() {
  if (nhoAAS && Date.now() - nhoAAS.luc < nhoAAS.han) return nhoAAS.d;
  let d = { bantin: {}, luandiem: {}, taiDuoc: false };
  for (const g of dsGoc()) {
    const [bt, ld] = await Promise.all([
      js(g + '/aas-bantin.json', 12000),
      js(g + '/aas-luandiem.json', 12000)
    ]);
    const a = (bt && bt.ma) || {}, b = (ld && ld.ma) || {};
    if (Object.keys(a).length || Object.keys(b).length) {
      d = { bantin: a, luandiem: b, taiDuoc: true };
      break;
    }
  }
  // Tải hỏng thì chỉ nhớ 1 phút, kẻo cả nửa tiếng sau vẫn báo rỗng oan.
  nhoAAS = { luc: Date.now(), han: d.taiDuoc ? 1800000 : 60000, d };
  return d;
}

const dong = a => (Array.isArray(a) ? a : [a]).filter(Boolean).map(x => '· ' + x).join('\n');

async function cuLuanDiem(ma) {
  const d = await layAAS();
  const b = d.bantin[ma], l = d.luandiem[ma];
  // Kho không tải được thì TRẢ RỖNG, đừng báo "chưa có báo cáo": hai chuyện đó
  // khác nhau, và báo sai làm trợ lý nói "mã này không có báo cáo nào" trong khi
  // báo cáo vẫn nằm đó.
  if (!d.taiDuoc) return null;
  if (!b && !l) return 'Chưa có báo cáo phân tích nào cho ' + ma + ' trong kho của trang.';
  const p = ['LUẬN ĐIỂM & DỰ PHÓNG ' + ma];
  if (b) {
    if (b.ngay) p.push('Báo cáo gần nhất: ' + b.ngay);
    if (b.mot_cau) p.push('Một câu: ' + b.mot_cau);
    const muc = [['du_an', 'Dự án / tài sản'], ['du_phong', 'Dự phóng'],
      ['ket_qua', 'Kết quả kinh doanh'], ['cot_loi', 'Mảng cốt lõi'],
      ['tai_chinh', 'Tài chính & nợ'], ['ho_tro', 'Yếu tố hỗ trợ'],
      ['dinh_gia', 'Định giá'], ['luu_y', 'Rủi ro / lưu ý']];
    for (const [k, ten] of muc) if (b[k] && b[k].length) p.push(ten + ':\n' + dong(b[k]));
  }
  if (l) {
    if (!b) p.push('Báo cáo: ' + (l.ngay || '?') + (l.tieuDe ? ' — ' + l.tieuDe : ''));
    if (l.tomTat) p.push('Tóm tắt: ' + l.tomTat);
    if (l.facts && l.facts.length)
      p.push('Số liệu chốt:\n' + dong(l.facts.map(f => f.l + ': ' + f.v)));
    if (l.chiSo && l.chiSo.length)
      p.push('Chỉ số:\n' + dong(l.chiSo.map(f => f.l + ' ' + f.v + (f.d ? ' (' + f.d + ')' : ''))));
  }
  return p.join('\n');
}

/* ── khối ngoại theo từng phiên (VNDirect) ── */
async function cuKhoiNgoai(ma, n) {
  const sl = Math.max(1, Math.min(30, +n || 10));
  const j = await js('https://api-finfo.vndirect.com.vn/v4/foreigns?q=code:' + ma
    + '&sort=tradingDate:desc&size=' + sl, 10000, { 'User-Agent': 'Mozilla/5.0' });
  const d = (j && j.data) || [];
  if (!d.length) return 'Không lấy được dữ liệu khối ngoại của ' + ma + '.';
  let rong = 0, muaP = 0, banP = 0;
  const h = [];
  for (const x of d) {
    rong += x.netVal || 0;
    if ((x.netVal || 0) > 0) muaP++; else if ((x.netVal || 0) < 0) banP++;
    h.push('· ' + x.tradingDate + ': mua ' + fmTy(x.buyVal) + ' tỷ, bán ' + fmTy(x.sellVal)
      + ' tỷ, ròng ' + dau(x.netVal) + fmTy(x.netVal) + ' tỷ');
  }
  const cuoi = d[0];
  const room = (cuoi.totalRoom && cuoi.currentRoom != null)
    ? ('\nRoom ngoại còn ' + vn(cuoi.currentRoom) + ' / ' + vn(cuoi.totalRoom) + ' cp ('
       + fm(cuoi.currentRoom / cuoi.totalRoom * 100) + '%)') : '';
  return 'KHỐI NGOẠI ' + ma + ' — ' + d.length + ' phiên gần nhất (VNDirect, mới → cũ)\n'
    + h.join('\n')
    + '\nCộng dồn ' + d.length + ' phiên: ròng ' + dau(rong) + fmTy(rong)
    + ' tỷ · mua ròng ' + muaP + ' phiên / bán ròng ' + banP + ' phiên' + room;
}

/* ── một bảng của báo cáo tài chính, theo quý (24hMoney) ──
   headers xen kẽ: {normal} rồi {percent} của cùng quý năm trước. */
const BANG = {
  can_doi: { view: 1, ten: 'BẢNG CÂN ĐỐI KẾ TOÁN' },
  ket_qua: { view: 2, ten: 'KẾT QUẢ KINH DOANH' },
  luu_chuyen_tien: { view: 3, ten: 'LƯU CHUYỂN TIỀN TỆ' }
};
async function cuBaoCao(ma, bang, soQuy) {
  const b = BANG[bang] || BANG.can_doi;
  const sl = Math.max(1, Math.min(6, +soQuy || 4));
  const j = await js('https://api-finance-t19.24hmoney.vn/v1/web/company/financial-report?symbol='
    + ma + '&type=1&period=2&view=' + b.view + '&expanded=true', 12000);
  const hd = j && j.data && j.data.headers, rows = j && j.data && j.data.rows;
  if (!hd || !rows || !rows.length) return 'Không lấy được ' + b.ten.toLowerCase() + ' của ' + ma + '.';

  // vị trí các cột số thật (bỏ cột phần trăm)
  const cot = [];
  for (let k = 0; k < hd.length && cot.length < sl; k++) {
    if (hd[k] && hd[k].type !== 'percent')
      cot.push({ k, ten: 'Q' + hd[k].quarter + '/' + hd[k].year,
                 pc: (hd[k + 1] && hd[k + 1].type === 'percent') ? k + 1 : -1 });
  }
  if (!cot.length) return 'Không đọc được kỳ báo cáo của ' + ma + '.';

  const d = ['' + b.ten + ' ' + ma + ' — đơn vị TỶ ĐỒNG, kèm % so với cùng quý năm trước',
    'Kỳ: ' + cot.map(c => c.ten).join(' · ')];
  let dem = 0;
  for (const r of rows) {
    if (dem >= 34) break;
    const v = r.values || [];
    const o = [];
    for (const c of cot) {
      if (v[c.k] == null) { o.push('–'); continue; }
      const pc = c.pc >= 0 && v[c.pc] != null ? ' (' + dau(v[c.pc]) + fm(v[c.pc]) + '%)' : '';
      o.push(fm(v[c.k]) + pc);
    }
    if (o.every(x => x === '–')) continue;
    d.push('· ' + (r.name || r.key) + ': ' + o.join(' | '));
    dem++;
  }
  return d.join('\n');
}

/* ─────────── khai báo công cụ cho model ─────────── */
// Một bản khai duy nhất, dịch ra hai định dạng (Google / OpenAI) ở dưới.
const S = (mo, bb) => ({ type: 'string', description: mo, enum: bb });
const CONG_CU = [
  { ten: 'ho_so_ma',
    mo: 'Hồ sơ đầy đủ một mã: giá, MA50/150/200, đỉnh-đáy 52 tuần, khối lượng, sức mạnh so với VNINDEX, P/E, P/B, ROE, vốn hoá, room ngoại, doanh thu và lợi nhuận 4 quý gần nhất. Gọi cho MỖI mã cần nói tới.',
    thamSo: { ma: S('Mã chứng khoán, 3 chữ in hoa, ví dụ KDH') }, batBuoc: ['ma'] },
  { ten: 'tin_ma',
    mo: 'Tin mới nhất của một mã: công bố thông tin của doanh nghiệp và tiêu đề báo cáo khuyến nghị của các công ty chứng khoán, kèm ngày. Dùng khi hỏi "đang có gì mới", "tin gì", "CTCK nói gì".',
    thamSo: { ma: S('Mã chứng khoán') }, batBuoc: ['ma'] },
  { ten: 'luan_diem',
    mo: 'Luận điểm đầu tư gạn từ báo cáo phân tích: DỰ ÁN và quỹ đất, DỰ PHÓNG lợi nhuận các năm tới, kết quả kinh doanh, mảng cốt lõi, tình hình nợ, định giá, rủi ro. Dùng cho mọi câu hỏi kiểu "có dự án gì", "dự phóng ra sao", "luận điểm đầu tư", "câu chuyện của mã này".',
    thamSo: { ma: S('Mã chứng khoán') }, batBuoc: ['ma'] },
  { ten: 'khoi_ngoai',
    mo: 'Khối ngoại mua bán ròng theo TỪNG PHIÊN, cộng dồn nhiều phiên, và room ngoại còn lại. Dùng khi hỏi về nước ngoài, NN, dòng tiền ngoại.',
    thamSo: { ma: S('Mã chứng khoán'), so_phien: { type: 'integer', description: 'Số phiên cần xem, 1 đến 30. Không nói rõ thì 10.' } },
    batBuoc: ['ma'] },
  { ten: 'bao_cao_tai_chinh',
    mo: 'Một bảng của báo cáo tài chính theo quý, từng chỉ tiêu một, kèm % tăng giảm so với cùng quý năm trước. Dùng khi hỏi đúng một chỉ tiêu: hàng tồn kho, người mua trả tiền trước, nợ vay, tiền mặt, dòng tiền kinh doanh, biên lợi nhuận…',
    thamSo: { ma: S('Mã chứng khoán'),
      bang: S('Bảng cần xem: can_doi cho tài sản - nợ - vốn (tồn kho, tiền, nợ vay); ket_qua cho doanh thu - chi phí - lợi nhuận; luu_chuyen_tien cho dòng tiền.',
              ['can_doi', 'ket_qua', 'luu_chuyen_tien']),
      so_quy: { type: 'integer', description: 'Số quý cần xem, 1 đến 6. Không nói rõ thì 4.' } },
    batBuoc: ['ma', 'bang'] },
  { ten: 'thi_truong',
    mo: 'Bức tranh chung: VNINDEX và biến động 1/3/12 tháng, cùng các chỉ số quốc tế (Nasdaq, S&P 500, Dow Jones, VIX, Nikkei, KOSPI, Hang Seng, vàng, dầu, chỉ số USD). Dùng khi hỏi về thị trường chung hoặc "đêm qua Mỹ thế nào".',
    thamSo: {}, batBuoc: [] }
];

// Hàm không có tham số thì KHÔNG khai "parameters": Gemini trả 400
// INVALID_ARGUMENT với schema object mà properties rỗng.
function khungThamSo(c) {
  if (!c.thamSo || !Object.keys(c.thamSo).length) return null;
  const k = { type: 'object', properties: c.thamSo };
  if (c.batBuoc && c.batBuoc.length) k.required = c.batBuoc;
  return k;
}
function khaiBaoGoogle() {
  return CONG_CU.map(c => {
    const o = { name: c.ten, description: c.mo };
    const k = khungThamSo(c); if (k) o.parameters = k;
    return o;
  });
}
function khaiBaoOai() {
  return CONG_CU.map(c => {
    const f = { name: c.ten, description: c.mo };
    f.parameters = khungThamSo(c) || { type: 'object', properties: {} };
    return { type: 'function', function: f };
  });
}

/* ─────────── chạy một lời gọi ─────────── */
const LA_MA = s => /^[A-Z]{3}$/.test(String(s || '').trim().toUpperCase());

// nhoSan: các công cụ lớp cũ đã lấy sẵn, truyền từ chat.js vào
export async function chayCongCu(goi, nhoSan) {
  const ten = goi.ten;
  const a = goi.args || {};
  const ma = String(a.ma || '').trim().toUpperCase();
  if (ten !== 'thi_truong' && !LA_MA(ma)) return null;
  try {
    if (ten === 'ho_so_ma') return await nhoSan.hoSoMa(ma);
    if (ten === 'tin_ma') return await nhoSan.layTin(ma);
    if (ten === 'thi_truong') return await nhoSan.buocTranh();
    if (ten === 'luan_diem') return await cuLuanDiem(ma);
    if (ten === 'khoi_ngoai') return await cuKhoiNgoai(ma, a.so_phien);
    if (ten === 'bao_cao_tai_chinh') return await cuBaoCao(ma, a.bang, a.so_quy);
  } catch (e) { return null; }
  return null;
}

/* tên gọi bằng tiếng người, để hiện cho người dùng thấy agent đã tra những gì */
const TEN_VIET = { ho_so_ma: 'hồ sơ', tin_ma: 'tin mới', luan_diem: 'luận điểm',
  khoi_ngoai: 'khối ngoại', bao_cao_tai_chinh: 'BCTC', thi_truong: 'thị trường chung' };
export function nhanViet(goi) {
  const a = goi.args || {};
  const ma = String(a.ma || '').toUpperCase();
  let t = TEN_VIET[goi.ten] || goi.ten;
  if (goi.ten === 'bao_cao_tai_chinh')
    t += ' ' + ({ can_doi: 'cân đối', ket_qua: 'kết quả KD', luu_chuyen_tien: 'dòng tiền' }[a.bang] || '');
  if (goi.ten === 'khoi_ngoai' && a.so_phien) t += ' ' + a.so_phien + ' phiên';
  return (t + (ma ? ' ' + ma : '')).trim();
}

/* ─────────── lượt gọi model để CHỌN công cụ ─────────── */
const HE_THONG_CHON = `Bạn là bộ chọn công cụ của một trợ lý phân tích chứng khoán Việt Nam.

Nhiệm vụ DUY NHẤT của bạn: đọc câu hỏi rồi gọi những công cụ cần thiết để lấy đủ số liệu. TUYỆT ĐỐI KHÔNG viết câu trả lời cho người dùng — người khác sẽ làm việc đó.

Cách chọn:
· Gọi nhiều công cụ trong cùng một lượt nếu cần. Tối đa 6 lời gọi.
· Câu hỏi nhắc nhiều mã, hoặc so sánh, thì gọi công cụ cho TỪNG mã.
· Hỏi dự án, quỹ đất, dự phóng, luận điểm, câu chuyện doanh nghiệp → luan_diem.
· Hỏi một chỉ tiêu tài chính cụ thể (hàng tồn kho, nợ vay, tiền mặt, người mua trả trước, dòng tiền) → bao_cao_tai_chinh.
· Hỏi nước ngoài / NN / dòng tiền ngoại → khoi_ngoai.
· Hỏi giá, định giá, P/E, MA, sức mạnh, khối lượng → ho_so_ma.
· Hỏi có tin gì mới, CTCK nói gì → tin_ma.
· Hỏi thị trường chung, VNINDEX, chứng khoán Mỹ đêm qua → thi_truong.
· Câu hỏi chỉ dựa vào số đang hiện trên trang, hoặc nói chuyện ngoài lề, thì ĐỪNG gọi gì cả: trả lời đúng một chữ KHONG.`;

async function chonGoogle(key, model, nhacNho, han) {
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/'
      + model + ':generateContent', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    signal: AbortSignal.timeout(han),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: HE_THONG_CHON }] },
      contents: [{ role: 'user', parts: [{ text: nhacNho }] }],
      tools: [{ functionDeclarations: khaiBaoGoogle() }],
      toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
      // phải để rộng: model có thể tiêu token vào phần suy nghĩ trước khi gọi
      generationConfig: { maxOutputTokens: 2048, temperature: 0 }
    })
  });
  if (!r.ok) return [];
  const j = await r.json().catch(() => null);
  const ps = j && j.candidates && j.candidates[0] && j.candidates[0].content
          && j.candidates[0].content.parts;
  const ra = [];
  if (ps) for (const p of ps) if (p.functionCall && p.functionCall.name)
    ra.push({ ten: p.functionCall.name, args: p.functionCall.args || {} });
  return ra;
}

async function chonOai(goc, key, model, nhacNho, han, themHeader) {
  const r = await fetch(goc + '/chat/completions', {
    method: 'POST',
    headers: Object.assign({ 'content-type': 'application/json',
      authorization: 'Bearer ' + key }, themHeader || {}),
    signal: AbortSignal.timeout(han),
    body: JSON.stringify({
      model, temperature: 0, max_tokens: 1024, stream: false,
      messages: [{ role: 'system', content: HE_THONG_CHON },
                 { role: 'user', content: nhacNho }],
      tools: khaiBaoOai(), tool_choice: 'auto'
    })
  });
  if (!r.ok) return [];
  const j = await r.json().catch(() => null);
  const tc = j && j.choices && j.choices[0] && j.choices[0].message
          && j.choices[0].message.tool_calls;
  const ra = [];
  if (Array.isArray(tc)) for (const x of tc) {
    const f = x.function || {};
    if (!f.name) continue;
    let args = {};
    try { args = typeof f.arguments === 'string' ? JSON.parse(f.arguments) : (f.arguments || {}); }
    catch (e) {}
    ra.push({ ten: f.name, args });
  }
  return ra;
}

/* Trả về danh sách lời gọi đã lọc sạch, hoặc [] nếu không cần gì / lỗi.
   Lỗi ở đây KHÔNG được làm hỏng lượt hỏi: thiếu công cụ thì trợ lý vẫn trả lời
   bằng bối cảnh trang như lối cũ. */
export async function chonCongCu(nhaCungCap, cauHoi, tenTrang, maTrang, han) {
  const nhacNho = [
    'Trang đang mở: ' + (tenTrang || '?') + (maTrang ? ' · mã đang xem: ' + maTrang : ''),
    'Câu hỏi của người dùng:',
    String(cauHoi || '').slice(0, 3000)
  ].join('\n');
  let goi = [];
  try {
    goi = nhaCungCap.nha === 'google'
      ? await chonGoogle(nhaCungCap.key, nhaCungCap.model, nhacNho, han)
      : await chonOai(nhaCungCap.goc, nhaCungCap.key, nhaCungCap.model, nhacNho, han,
                      nhaCungCap.header);
  } catch (e) { return []; }

  const biet = new Set(CONG_CU.map(c => c.ten));
  const ra = [], thay = new Set();
  for (const g of goi) {
    if (!biet.has(g.ten)) continue;
    const kh = g.ten + '|' + String((g.args || {}).ma || '').toUpperCase()
             + '|' + String((g.args || {}).bang || '');
    if (thay.has(kh)) continue;
    thay.add(kh); ra.push(g);
    if (ra.length >= 6) break;
  }
  return ra;
}

export const SO_CONG_CU = CONG_CU.length;
