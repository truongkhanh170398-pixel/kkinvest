/* Máy tính backtest cho trang backtest.html — chạy trong Web Worker, hoặc trong Node để kiểm.
 *
 * Quy ước khớp lệnh (giống giao dịch thật ở VN):
 *   - Tín hiệu tính ở giá ĐÓNG CỬA phiên t → lệnh khớp ở giá MỞ CỬA phiên t+1. Không nhìn trước.
 *   - Phí mua/bán và thuế bán tính theo % giá trị (mặc định 0,15% / 0,15% + 0,1%).
 *   - T+2.5: hàng về chiều T+2 nên chỉ bán được từ phiên T+2 (cắt lỗ trong phiên) và
 *     lệnh theo tín hiệu đóng cửa khớp sớm nhất ở mở cửa T+3.
 *   - Phiên trần trắng (cao = thấp, tăng ≥ 6,5%) không mua được; sàn trắng không bán được.
 *   - Mỗi mã giữ một vị thế toàn bộ vốn, lãi nhập gốc.
 *
 * DuckMan và Weinstein CHÉP NGUYÊN công thức từ loc-duckman.html và weinstein.html, chỉ đổi
 * cách gọi để tính được cho từng phiên. Sửa công thức ở trang gốc thì phải sửa cả ở đây.
 */
(function (goc) {
  'use strict';

  /* ───────── chỉ báo ───────── */
  function sma(a, n) { const o = Array(a.length).fill(null); let s = 0; for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) o[i] = s / n; } return o; }
  function ema(a, n) { const o = Array(a.length).fill(null); const k = 2 / (n + 1); let p = null; for (let i = 0; i < a.length; i++) { p = (p == null) ? a[i] : a[i] * k + p * (1 - k); o[i] = p; } return o; }
  const MA = sma;
  function weekKey(d) { const dt = new Date(d + 'T00:00:00Z'); const day = (dt.getUTCDay() + 6) % 7; dt.setUTCDate(dt.getUTCDate() - day); return dt.toISOString().slice(0, 10); }
  const monthKey = d => d.slice(0, 7);
  function agg(rows, keyFn) { const m = new Map(); for (const r of rows) { const k = keyFn(r.d); let g = m.get(k); if (!g) { g = { k, o: r.o, h: r.h, l: r.l, c: r.c }; m.set(k, g); } else { if (r.h > g.h) g.h = r.h; if (r.l < g.l) g.l = r.l; g.c = r.c; } } return [...m.values()]; }

  /* ───────── VN-Index làm chuẩn RS (cùng cách dựng với hai trang lọc) ───────── */
  function dungIDX(R) {
    const closeMap = {}, dates = []; R.forEach(r => { closeMap[r.d] = r.c; dates.push(r.d); });
    function closeAt(d) { if (closeMap[d] != null) return closeMap[d]; let lo = 0, hi = dates.length - 1, res = null; while (lo <= hi) { const m = (lo + hi) >> 1; if (dates[m] <= d) { res = closeMap[dates[m]]; lo = m + 1; } else hi = m - 1; } return res; }
    // tuần của VN-Index tính tới ngày d (tuần đang dở chỉ gồm các phiên ≤ d) — để không nhìn trước
    // dựng sẵn cho mọi phiên của VN-Index: tuần đang dở tới phiên đó + 51 tuần trước
    const tuanMoi = {}; { const xong = []; let cur = null;
      for (const r of R) {
        const k = weekKey(r.d);
        if (!cur || cur.k !== k) { if (cur) xong.push(cur); cur = { k, h: r.h, l: r.l, c: r.c }; } else cur = { k, h: Math.max(cur.h, r.h), l: Math.min(cur.l, r.l), c: r.c };
        let mh = cur.h; for (let q = Math.max(0, xong.length - 51); q < xong.length; q++) mh = Math.max(mh, xong[q].h);
        const tr = xong[xong.length - 1];
        tuanMoi[r.d] = { k, h52: mh, c: cur.c, l: cur.l, prevL: tr ? tr.l : cur.l, prevC: tr ? tr.c : cur.c };
      } }
    // ngày mã có phiên mà VN-Index không có (hiếm): lấy phiên VN-Index gần nhất trước đó TRONG CÙNG tuần
    function tuanTai(d) {
      if (tuanMoi[d]) return tuanMoi[d];
      let lo = 0, hi = dates.length - 1, res = null; while (lo <= hi) { const m = (lo + hi) >> 1; if (dates[m] <= d) { res = dates[m]; lo = m + 1; } else hi = m - 1; }
      return res && tuanMoi[res].k === weekKey(d) ? tuanMoi[res] : null;
    }
    return { closeAt, tuan: tuanTai };
  }

  /* ───────── DuckMan Score tại phiên i (chỉ dùng dữ liệu tới phiên i) ─────────
     Chép từ duckScan() của loc-duckman.html. Ở trang gốc RS 52W, ATH, tuần, tháng đều
     tính trên toàn bộ dữ liệu tải về tới hôm nay; ở đây tính trên R[0..i]. */
  function duckTai(R, i, IDX) {
    const S = R.slice(0, i + 1), n = S.length; if (n < 40) return null;
    const C = S.map(r => r.c), H = S.map(r => r.h), L = S.map(r => r.l), O = S.map(r => r.o), D = S.map(r => r.d), j = n - 1;
    const e5 = ema(C, 5), e8 = ema(C, 8), s10 = sma(C, 10), e21 = ema(C, 21);
    const dMAsOrder = e5[j] > e8[j] && e8[j] > s10[j] && s10[j] > e21[j];
    let maxC = -1e18; for (let k = 0; k < n; k++) if (C[k] > maxC) maxC = C[k]; const isATH = C[j] >= maxC * 0.999;
    let rsNewHigh = false;
    { const ic = IDX.closeAt(D[j]), cur = ic ? C[j] / ic : null;
      if (cur != null) { let mx = -1e18, cnt = 0; for (let k = Math.max(0, n - 252); k < n; k++) { const c2 = IDX.closeAt(D[k]); if (c2) { const rs = C[k] / c2; if (rs > mx) mx = rs; cnt++; } } rsNewHigh = cnt > 10 && cur >= mx * 0.999; } }
    const wk = agg(S, weekKey), wn = wk.length, wi = wn - 1; const wC = wk.map(x => x.c), wH = wk.map(x => x.h), wO = wk.map(x => x.o);
    let w52H = -1e18; for (let k = Math.max(0, wn - 52); k < wn; k++) if (wH[k] > w52H) w52H = wH[k];
    const pctOff = (w52H - wC[wi]) / w52H;
    let wOutperform = false, wdiverg = false;
    const idxW = IDX.tuan(D[j]);
    if (idxW && idxW.h52 > 0) { wOutperform = pctOff < ((idxW.h52 - idxW.c) / idxW.h52); wdiverg = wi > 0 && wH[wi] > wk[wi - 1].h && idxW.l < idxW.prevL; }
    const w5green = wn >= 5 && wk.slice(wn - 5).every(x => x.c > x.o);
    let wtight = false; if (wn >= 4) { const l4 = wC.slice(wn - 4), mx = Math.max(...l4), mn = Math.min(...l4); wtight = mn > 0 && (mx - mn) / mn < 0.05; }
    const mk = agg(S, monthKey), mn2 = mk.length, mi = mn2 - 1, mC = mk.map(x => x.c);
    const bigMove = (mi >= 1 && mC[mi] / mC[mi - 1] > 1.5) || (mi >= 2 && mC[mi] / mC[mi - 2] > 1.5) || (mi >= 3 && mC[mi] / mC[mi - 3] > 1.5) || (mi >= 6 && mC[mi] / mC[mi - 6] > 1.5);
    const ms10 = sma(mC, Math.min(10, mn2)), msL = sma(mC, Math.min(50, mn2));
    const mmaorder = ms10[mi] != null && msL[mi] != null && ms10[mi] > msL[mi] && mn2 >= 6;
    return { score: [isATH, rsNewHigh, dMAsOrder, wOutperform, wdiverg, w5green, wtight, bigMove, mmaorder].reduce((s, b) => s + (b ? 1 : 0), 0), e21: e21[j] };
  }

  /* Bản NHANH của duckTai cho cả chuỗi: cùng kết quả (kiểm bằng so từng phiên với duckTai),
     nhưng dựng tuần/tháng một lần thay vì cắt lại dữ liệu ở mỗi phiên. Tuần/tháng đang dở
     ở phiên i gồm các phiên từ đầu tuần/tháng tới i — đúng như duckTai thấy khi cắt R[0..i]. */
  function duckAll(R, IDX, tu) {
    const n = R.length, C = R.map(r => r.c), D = R.map(r => r.d);
    const e5 = ema(C, 5), e8 = ema(C, 8), s10 = sma(C, 10), e21 = ema(C, 21);
    const rs = D.map((d, k) => { const ic = IDX.closeAt(d); return ic ? C[k] / ic : null; });
    // tuần, tháng: dựng từng nhóm (nhóm cuối của phiên i chỉ tính tới i)
    function nhom(keyFn) {
      const ds = [], cua = Array(n);                  // cua[i] = { truoc: [các nhóm đã xong], dang: nhóm dở tới i }
      let cur = null;
      for (let i = 0; i < n; i++) {
        const k = keyFn(D[i]);
        if (!cur || cur.k !== k) { if (cur) ds.push(cur); cur = { k, o: R[i].o, h: R[i].h, l: R[i].l, c: R[i].c }; }
        else { cur = { k, o: cur.o, h: Math.max(cur.h, R[i].h), l: Math.min(cur.l, R[i].l), c: R[i].c }; }
        cua[i] = { soXong: ds.length, dang: cur };
      }
      return { ds, cua };
    }
    const W = nhom(weekKey), M = nhom(monthKey);
    const score = Array(n).fill(null);
    let maxC = -1e18;
    for (let i = 0; i < n; i++) {
      if (C[i] > maxC) maxC = C[i];
      if (i < Math.max(39, tu - 1)) continue;          // duckTai cần ≥ 40 phiên; trước tu không cần
      const j = i;
      const dMAsOrder = e5[j] > e8[j] && e8[j] > s10[j] && s10[j] > e21[j];
      const isATH = C[j] >= maxC * 0.999;
      let rsNewHigh = false;
      if (rs[j] != null) { let mx = -1e18, cnt = 0; for (let k = Math.max(0, i + 1 - 252); k <= i; k++) if (rs[k] != null) { if (rs[k] > mx) mx = rs[k]; cnt++; } rsNewHigh = cnt > 10 && rs[j] >= mx * 0.999; }
      const w = W.cua[i], wk = W.ds.slice(Math.max(0, w.soXong - 52), w.soXong).concat([w.dang]), wn = wk.length, wi = wn - 1;
      let w52H = -1e18; for (let k = Math.max(0, wn - 52); k < wn; k++) if (wk[k].h > w52H) w52H = wk[k].h;
      const pctOff = (w52H - wk[wi].c) / w52H;
      let wOutperform = false, wdiverg = false;
      const idxW = IDX.tuan(D[j]);
      if (idxW && idxW.h52 > 0) { wOutperform = pctOff < ((idxW.h52 - idxW.c) / idxW.h52); wdiverg = wi > 0 && wk[wi].h > wk[wi - 1].h && idxW.l < idxW.prevL; }
      const w5green = wn >= 5 && wk.slice(wn - 5).every(x => x.c > x.o);
      let wtight = false; if (wn >= 4) { const l4 = wk.slice(wn - 4).map(x => x.c), mx = Math.max(...l4), mn = Math.min(...l4); wtight = mn > 0 && (mx - mn) / mn < 0.05; }
      // tháng: cần đủ để tính SMA50 tháng như duckTai (sma trên toàn bộ tháng tới i)
      const m = M.cua[i], mk = M.ds.slice(0, m.soXong).concat([m.dang]), mn2 = mk.length, mi = mn2 - 1, mC = mk.map(x => x.c);
      const bigMove = (mi >= 1 && mC[mi] / mC[mi - 1] > 1.5) || (mi >= 2 && mC[mi] / mC[mi - 2] > 1.5) || (mi >= 3 && mC[mi] / mC[mi - 3] > 1.5) || (mi >= 6 && mC[mi] / mC[mi - 6] > 1.5);
      const tbCuoi = p => { if (mn2 < p) return null; let s = 0; for (let k = mn2 - p; k < mn2; k++) s += mC[k]; return s / p; };
      const p10 = Math.min(10, mn2), p50 = Math.min(50, mn2), ms10 = tbCuoi(p10), msL = tbCuoi(p50);
      const mmaorder = ms10 != null && msL != null && ms10 > msL && mn2 >= 6;
      score[i] = [isATH, rsNewHigh, dMAsOrder, wOutperform, wdiverg, w5green, wtight, bigMove, mmaorder].reduce((s, b) => s + (b ? 1 : 0), 0);
    }
    return { score, e21 };
  }

  /* ───────── Weinstein: mã Stage cho TỪNG phiên ─────────
     Chép nguyên vòng "stage per bar" của scan() trong weinstein.html. Vòng đó vốn chỉ
     nhìn lùi (MA, đỉnh/đáy 20 phiên, độ dốc 5 phiên), nên tính một lần là được cả chuỗi. */
  function weinsteinCodes(R, IDX) {
    const n = R.length, C = R.map(r => r.c), V = R.map(r => r.v), D = R.map(r => r.d);
    const M10 = MA(C, 10), M21 = MA(C, 21), M50 = MA(C, 50), M150 = MA(C, 150), M200 = MA(C, 200), avgVol = MA(V, 50);
    const rs = new Array(n); for (let k = 0; k < n; k++) { const vn = IDX.closeAt(D[k]); rs[k] = vn ? C[k] / vn * 100 : null; }
    const hh = (a, w, k) => { let m = -1e18; for (let q = Math.max(0, k - w + 1); q <= k; q++) if (a[q] != null && a[q] > m) m = a[q]; return m; };
    const ll = (a, w, k) => { let m = 1e18; for (let q = Math.max(0, k - w + 1); q <= k; q++) if (a[q] != null && a[q] < m) m = a[q]; return m; };
    const wa = Array(n).fill(0); let c0 = 0; for (let k = 0; k < n; k++) { if (M50[k] != null && C[k] > M50[k]) c0++; else c0 = 0; wa[k] = Math.min(c0, 60); }
    const code = Array(n).fill(0);
    for (let k = 0; k < n; k++) {
      if (M200[k] == null || M150[k] == null) continue;
      const slope = (M150[k] - (k >= 5 ? M150[k - 5] : M150[k])) / 5;
      const sUp = slope > 0, sFlat = Math.abs(slope) < 0.001 * M150[k], sDown = slope < 0;
      const dist = (C[k] - M150[k]) / M150[k] * 100;
      const rsDiv = (C[k] >= hh(C, 20, k) * 0.99999) && rs[k] != null && rs[k] < hh(rs, 20, k);
      const kmaEarly = M10[k] > M21[k] && M21[k] > M50[k];
      const s4 = sDown && C[k] < M150[k] && C[k] < M200[k] && M10[k] < M21[k] && M21[k] < M50[k];
      const s3 = !s4 && (sFlat || (sUp && dist > 25 && rsDiv));
      const s2 = C[k] > M150[k] && C[k] > M200[k] && sUp && !s3 && !s4;
      let cd;
      if (s4) { if (C[k] < ll(C, 20, k) * 1.02 && V[k] > avgVol[k] * 1.5) cd = 41; else if (sDown && M10[k] < M21[k]) cd = 42; else cd = 43; }
      else if (s3) { if (rsDiv && sFlat) cd = 31; else if ((M150[k] > C[k] && M150[k - 1] <= C[k - 1]) || (C[k] < M150[k] && C[k - 1] > M150[k - 1])) cd = 32; else cd = 33; }
      else if (s2) { if (dist < 15 && wa[k] <= 8 && kmaEarly) cd = 21; else if (dist > 25 || wa[k] > 20) cd = 22; else cd = 20; }
      else { if (sDown || (sFlat && C[k] < M150[k])) cd = 11; else cd = 12; }
      code[k] = cd;
    }
    return code;
  }

  /* ───────── tín hiệu theo chiến lược: mua[i], ban[i] tại giá đóng cửa phiên i ───────── */
  const CHIEN_LUOC = {
    duckman: { ten: 'DuckMan ≥4/9', luat: 'Mua khi DuckMan Score ≥ 4/9. Bán khi giá đóng cửa dưới EMA21.' },
    weinstein: { ten: 'Weinstein Stage 2', luat: 'Mua khi chuyển sang Stage 2A từ một Stage khác Stage 2. Bán khi rời Stage 2 (sang Stage 3 hoặc 4).' },
    ma20: { ten: 'Cắt MA20', luat: 'Mua khi giá đóng cửa cắt lên SMA20. Bán khi cắt xuống.' }
  };
  function tinHieu(cl, R, IDX, tu) {
    const n = R.length, mua = Array(n).fill(false), ban = Array(n).fill(false), C = R.map(r => r.c);
    if (cl === 'ma20') {
      const m = sma(C, 20);
      for (let i = 1; i < n; i++) if (m[i] != null && m[i - 1] != null) { if (C[i] > m[i] && C[i - 1] <= m[i - 1]) mua[i] = true; if (C[i] < m[i] && C[i - 1] >= m[i - 1]) ban[i] = true; }
    } else if (cl === 'weinstein') {
      const cd = weinsteinCodes(R, IDX), la2 = c => c >= 20 && c <= 22;
      /* Theo công thức của trang, mã KHÔNG BAO GIỜ nhảy thẳng vào 2A: lúc mới vào
         Stage 2 nó mang nhãn 2 hoặc 2B, vài phiên sau mới đủ điều kiện 2A (đo FPT
         5 năm: 11 lần vào Stage 2, 0 lần vào thẳng 2A). Nên mua ở phiên 2A ĐẦU TIÊN
         của mỗi đợt Stage 2 — đúng "2A đầu sóng = điểm mua" của trang Weinstein. */
      let daMua = false;
      for (let i = 1; i < n; i++) {
        if (!la2(cd[i])) daMua = false;
        else if (cd[i] === 21 && !daMua) { mua[i] = true; daMua = true; }
        if (cd[i] >= 30) ban[i] = true;
      }
    } else if (cl === 'canslim') {
      /* Chép nguyên scan() của diem-mua.html: MUA khi đóng cửa ≥ đỉnh 4 phiên trước,
         BÁN khi đóng cửa ≤ đáy 8 phiên trước; mỗi tín hiệu chỉ tính lần đầu sau tín
         hiệu ngược chiều (cờ inBuy/inSell như trang gốc). */
      const H = R.map(r => r.h), L = R.map(r => r.l); let inBuy = false, inSell = false;
      for (let i = 8; i < n; i++) {
        const m = C[i] >= H[i - 1] && C[i] >= H[i - 2] && C[i] >= H[i - 3] && C[i] >= H[i - 4];
        const b = C[i] <= L[i - 1] && C[i] <= L[i - 2] && C[i] <= L[i - 3] && C[i] <= L[i - 4] && C[i] <= L[i - 5] && C[i] <= L[i - 6] && C[i] <= L[i - 7] && C[i] <= L[i - 8];
        if (m && !inBuy) { inBuy = true; inSell = false; mua[i] = true; }
        if (b && !inSell) { inSell = true; inBuy = false; ban[i] = true; }
      }
    } else if (cl === 'duckman') {
      const d = duckAll(R, IDX, tu);
      for (let i = Math.max(1, tu - 1); i < n; i++) { if (d.score[i] == null) continue; if (d.score[i] >= 4) mua[i] = true; if (C[i] < d.e21[i]) ban[i] = true; }
    }
    return { mua, ban };
  }

  /* ───────── mô phỏng khớp lệnh ───────── */
  function moPhong(R, sig, cfg, tu) {
    const n = R.length, phiMua = cfg.phiMua / 100, phiBan = (cfg.phiBan + cfg.thueBan) / 100, cat = cfg.catLo > 0 ? cfg.catLo / 100 : 0;
    const V = R.map(r => r.v), C = R.map(r => r.c), gt20 = sma(R.map((r, k) => C[k] * V[k] * 1000), 20);
    const tranTrang = k => k > 0 && R[k].h === R[k].l && R[k].c >= R[k - 1].c * 1.065;
    const sanTrang = k => k > 0 && R[k].h === R[k].l && R[k].c <= R[k - 1].c * 0.935;
    const lenh = [], von = Array(n).fill(null); let tien = 1, giu = null;
    for (let i = tu; i < n; i++) {
      // 1) khớp lệnh chờ ở giá mở cửa
      if (giu && giu.choBan && i >= giu.vao + 3 && !sanTrang(i)) dong(i, R[i].o, giu.lyDo);
      else if (!giu && sig.cho && !tranTrang(i)) {
        giu = { vao: i, gia: R[i].o, sl: tien * (1 - phiMua) / R[i].o }; sig.cho = false;
      } else if (!giu) sig.cho = false;
      // 2) cắt lỗ trong phiên, từ T+2
      if (giu && cat && i >= giu.vao + 2 && R[i].l <= giu.gia * (1 - cat) && !sanTrang(i)) dong(i, Math.min(R[i].o, giu.gia * (1 - cat)), 'Cắt lỗ ' + cfg.catLo + '%');
      // 3) tín hiệu ở giá đóng cửa → lệnh cho phiên sau
      if (giu && !giu.choBan && sig.ban[i] && i >= giu.vao + 2) { giu.choBan = true; giu.lyDo = 'Tín hiệu bán'; }
      if (!giu && sig.mua[i] && i + 1 < n && (gt20[i] || 0) >= cfg.gtMin * 1e9) sig.cho = true;
      von[i] = giu ? giu.sl * C[i] * (1 - phiBan) : tien;
    }
    if (giu) { const t = lenh.length; dong(n - 1, C[n - 1], 'Còn giữ (tính theo giá đóng cửa cuối)'); lenh[t].mo = true; von[n - 1] = tien; }
    function dong(i, gia, lyDo) {
      const thu = giu.sl * gia * (1 - phiBan), lai = thu / tien - 1;
      lenh.push({ vao: R[giu.vao].d, giaVao: giu.gia, ra: R[i].d, giaRa: gia, phien: i - giu.vao, lai, lyDo });
      tien = thu; giu = null;
    }
    return { lenh, von };
  }

  /* ───────── chỉ số hiệu quả ───────── */
  function chiSo(von, R, tu, lenh) {
    const v = von.slice(tu).filter(x => x != null), nam = (v.length - 1) / 250;
    let dinh = -1, sut = 0; for (const x of v) { dinh = Math.max(dinh, x); sut = Math.max(sut, 1 - x / dinh); }
    const tong = v[v.length - 1] / v[0] - 1, thang = lenh.filter(l => l.lai > 0), thua = lenh.filter(l => l.lai <= 0);
    const tb = a => a.length ? a.reduce((s, l) => s + l.lai, 0) / a.length : 0, ga = a => a.reduce((s, l) => s + l.lai, 0);
    const trong = lenh.reduce((s, l) => s + l.phien, 0);
    return { tong, cagr: nam > 0 ? Math.pow(1 + tong, 1 / nam) - 1 : 0, sutMax: sut, soLenh: lenh.length, tyLeThang: lenh.length ? thang.length / lenh.length : 0,
      laiTB: tb(lenh), laiThangTB: tb(thang), lỗThuaTB: tb(thua), pf: thua.length && ga(thua) < 0 ? ga(thang) / -ga(thua) : null, phienTB: lenh.length ? trong / lenh.length : 0,
      thoiGianCam: trong / Math.max(1, v.length) };
  }
  function giuNguyen(R, tu) {
    const c0 = R[tu].c, von = R.map((r, k) => k < tu ? null : r.c / c0);
    return { von, cs: chiSo(von, R, tu, []) };
  }

  /* ───────── trọn một mã ─────────
     R: [{d,o,h,l,c,v}] tăng dần theo ngày; RI: như R cho VN-Index; cfg: phí, cắt lỗ, ngưỡng GT. */
  function chay(R, RI, cfg) {
    if (R.length < 300) throw new Error('chỉ có ' + R.length + ' phiên, cần ít nhất 300 (1 năm khởi động + giao dịch)');
    const IDX = dungIDX(RI), tu = Math.min(250, R.length - 50);
    const ra = { tu: R[tu].d, den: R[R.length - 1].d, cl: {} };
    for (const cl of cfg.chienLuoc) {
      const sig = tinHieu(cl, R, IDX, tu), m = moPhong(R, sig, cfg, tu);
      ra.cl[cl] = { lenh: m.lenh, von: cfg.gon ? null : m.von, cs: chiSo(m.von, R, tu, m.lenh) };
    }
    const g = giuNguyen(R, tu); ra.giu = { cs: g.cs, von: cfg.gon ? null : g.von };
    // VN-Index cùng khoảng thời gian, để so
    const mI = {}; RI.forEach(r => mI[r.d] = r.c); const i0 = mI[R[tu].d];
    if (i0) { const vI = R.map((r, k) => k < tu ? null : (mI[r.d] ? mI[r.d] / i0 : null)); let last = null; for (let k = tu; k < vI.length; k++) { if (vI[k] == null) vI[k] = last; last = vI[k]; } ra.vni = { cs: chiSo(vI, R, tu, []), von: cfg.gon ? null : vI }; }
    if (!cfg.gon) ra.ngay = R.map(r => r.d);
    return ra;
  }

  const API = { chay, CHIEN_LUOC, duckTai, duckAll, weinsteinCodes, dungIDX, tinHieu, moPhong, sma, ema };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else goc.BT = API;
  if (typeof WorkerGlobalScope !== 'undefined' && goc instanceof WorkerGlobalScope) goc.onmessage = ev => {
    const { id, R, RI, cfg } = ev.data;
    try { goc.postMessage({ id, kq: chay(R, RI, cfg) }); } catch (e) { goc.postMessage({ id, loi: String(e && e.message || e) }); }
  };
})(typeof self !== 'undefined' ? self : globalThis);
