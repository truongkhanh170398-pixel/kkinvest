/* Máy tính ARIMA cho trang arima.html — JavaScript thuần, không thư viện.
 *
 * Chạy được ở ba chỗ: Web Worker (trang gọi, để giao diện không đơ), trang
 * thường, và Node (để đối chiếu với statsmodels).
 *
 * Quy trình theo skill arima-du-bao:
 *   log giá → ADF + KPSS → chọn d → lưới p,q 0..3 theo AIC → chẩn đoán phần dư
 *   → backtest cuốn chiếu so với bước ngẫu nhiên → dự báo kèm dải 80%/95%.
 *
 * Ước lượng bằng hợp lý cực đại CHÍNH XÁC (bộ lọc Kalman), cùng cách với
 * statsmodels SARIMAX, không phải bản gần đúng CSS.
 */
(function (goc) {
  'use strict';

  /* ───────── phân phối ───────── */
  function lgamma(x) {
    const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
    let y = x, t = x + 5.5; t -= (x + 0.5) * Math.log(t);
    let s = 1.000000000190015;
    for (let j = 0; j < 6; j++) s += c[j] / ++y;
    return -t + Math.log(2.5066282746310005 * s / x);
  }
  // đuôi phải của hàm gamma không đầy đủ → p-value chi bình phương
  function gammaQ(a, x) {
    if (x <= 0) return 1;
    if (x < a + 1) {
      let ap = a, sum = 1 / a, del = sum;
      for (let n = 0; n < 1000; n++) { ap++; del *= x / ap; sum += del; if (Math.abs(del) < Math.abs(sum) * 1e-14) break; }
      return 1 - sum * Math.exp(-x + a * Math.log(x) - lgamma(a));
    }
    let b = x + 1 - a, c = 1e300, d = 1 / b, h = d;
    for (let i = 1; i < 1000; i++) {
      const an = -i * (i - a); b += 2;
      d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300;
      c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
      d = 1 / d; const del = d * c; h *= del; if (Math.abs(del - 1) < 1e-14) break;
    }
    return Math.exp(-x + a * Math.log(x) - lgamma(a)) * h;
  }
  const chi2sf = (x, df) => gammaQ(df / 2, x / 2);
  const normCdf = z => z < 0 ? 0.5 * gammaQ(0.5, z * z / 2) : 1 - 0.5 * gammaQ(0.5, z * z / 2);
  const p2phia = z => gammaQ(0.5, z * z / 2);
  const Z80 = 1.2815515655446004, Z95 = 1.959963984540054;

  /* ───────── đại số nhỏ ───────── */
  function giaiHe(A, b) {            // khử Gauss có chọn trụ; A, b bị sửa
    const n = b.length;
    for (let i = 0; i < n; i++) {
      let m = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[m][i])) m = r;
      if (Math.abs(A[m][i]) < 1e-300) return null;
      [A[i], A[m]] = [A[m], A[i]]; [b[i], b[m]] = [b[m], b[i]];
      for (let r = i + 1; r < n; r++) {
        const f = A[r][i] / A[i][i]; if (!f) continue;
        for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
        b[r] -= f * b[i];
      }
    }
    const x = new Array(n);
    for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c]; x[i] = s / A[i][i]; }
    return x;
  }
  function nghichDao(A) {
    const n = A.length, cot = [];
    for (let j = 0; j < n; j++) {
      const x = giaiHe(A.map(r => r.slice()), A.map((_, i) => i === j ? 1 : 0));
      if (!x) return null; cot.push(x);
    }
    return A.map((_, i) => cot.map(c => c[i]));
  }
  const tb = a => a.reduce((s, x) => s + x, 0) / a.length;

  // hồi quy OLS có hằng số (trừ trung bình trước cho ổn định số)
  function ols(X, y) {               // X: mảng các CỘT, không kể hằng số
    const n = y.length, k = X.length, my = tb(y), mx = X.map(tb);
    const XtX = [], Xty = [];
    for (let i = 0; i < k; i++) {
      XtX.push(new Array(k)); let s = 0;
      for (let t = 0; t < n; t++) s += (X[i][t] - mx[i]) * (y[t] - my);
      Xty.push(s);
    }
    for (let i = 0; i < k; i++) for (let j = i; j < k; j++) {
      let s = 0; for (let t = 0; t < n; t++) s += (X[i][t] - mx[i]) * (X[j][t] - mx[j]);
      XtX[i][j] = XtX[j][i] = s;
    }
    const inv = k ? nghichDao(XtX) : []; if (!inv) return null;
    const b = inv.map(r => r.reduce((s, v, j) => s + v * Xty[j], 0));
    let ssr = 0, sst = 0;
    for (let t = 0; t < n; t++) {
      let e = y[t] - my; sst += e * e;
      for (let i = 0; i < k; i++) e -= b[i] * (X[i][t] - mx[i]);
      ssr += e * e;
    }
    const s2 = ssr / (n - k - 1);
    return { b, se: inv.map((r, i) => Math.sqrt(r[i] * s2)), ssr, r2: 1 - ssr / sst, n, k: k + 1,
      aic: n * Math.log(ssr / n) + n * (1 + Math.log(2 * Math.PI)) + 2 * (k + 1) };
  }

  /* ───────── kiểm định dừng ───────── */
  const saiPhan = a => { const o = new Array(a.length - 1); for (let i = 1; i < a.length; i++) o[i - 1] = a[i] - a[i - 1]; return o; };

  // ADF có hằng số, số trễ chọn theo AIC. H0: có nghiệm đơn vị (KHÔNG dừng)
  function adf(y) {
    const n = y.length, dy = saiPhan(y);
    const maxlag = Math.min(Math.ceil(12 * Math.pow(n / 100, 0.25)), Math.floor(n / 2) - 2);
    const chay = (L, dau) => {
      const yy = [], cols = Array.from({ length: L + 1 }, () => []);
      for (let t = dau; t < dy.length; t++) {
        yy.push(dy[t]); cols[0].push(y[t]);
        for (let l = 1; l <= L; l++) cols[l].push(dy[t - l]);
      }
      return ols(cols, yy);
    };
    let tot = 0, min = Infinity;
    for (let L = 0; L <= maxlag; L++) { const r = chay(L, maxlag); if (r && r.aic < min) { min = r.aic; tot = L; } }
    const r = chay(tot, tot), tau = r.b[0] / r.se[0];
    // xấp xỉ MacKinnon (1994)
    let p;
    if (tau > 2.74) p = 1; else if (tau < -18.83) p = 0;
    else if (tau <= -1.61) p = normCdf(2.1659 + 1.4412 * tau + 0.038269 * tau * tau);
    else p = normCdf(1.7339 + 0.93202 * tau - 0.12745 * tau * tau - 0.010368 * tau * tau * tau);
    return { tk: tau, p, tre: tot };
  }

  // KPSS quanh hằng số, số trễ tự chọn (Hobijn). H0: DỪNG. p bị chặn trong [0,01; 0,10]
  function kpss(y) {
    const n = y.length, m = tb(y), r = y.map(x => x - m);
    const tich = i => { let s = 0; for (let t = i; t < n; t++) s += r[t] * r[t - i]; return s; };
    const cl = Math.floor(Math.pow(n, 2 / 9));
    let s0 = tich(0) / n, s1 = 0;
    for (let i = 1; i <= cl; i++) { const c = tich(i) / (n / 2); s0 += c; s1 += i * c; }
    const tre = Math.min(Math.floor(1.1447 * Math.pow((s1 / s0) ** 2, 1 / 3) * Math.pow(n, 1 / 3)), n - 1);
    let eta = 0, cs = 0; for (let t = 0; t < n; t++) { cs += r[t]; eta += cs * cs; }
    let v = tich(0); for (let i = 1; i <= tre; i++) v += 2 * tich(i) * (1 - i / (tre + 1));
    const tk = eta / (n * n) / (v / n), C = [0.347, 0.463, 0.574, 0.739], P = [0.10, 0.05, 0.025, 0.01];
    let p = tk <= C[0] ? 0.10 : 0.01;
    for (let i = 0; i < 3; i++) if (tk > C[i] && tk <= C[i + 1]) p = P[i] + (P[i + 1] - P[i]) * (tk - C[i]) / (C[i + 1] - C[i]);
    return { tk, p, tre };
  }

  /* Chọn d. Chỉ coi là dừng ngay (d=0) khi CẢ HAI kiểm định cùng nói dừng;
     chỉ sai phân lần hai khi CẢ HAI cùng nói lợi suất vẫn chưa dừng. */
  function chonD(y) {
    const muc = [{ d: 0, adf: adf(y), kpss: kpss(y) }], dy = saiPhan(y);
    muc.push({ d: 1, adf: adf(dy), kpss: kpss(dy) });
    for (const m of muc) {
      const a = m.adf.p < 0.05, k = m.kpss.p >= 0.05;
      m.kl = a && k ? 'dung' : !a && !k ? 'khong' : 'mauthuan';
    }
    const d = muc[0].kl === 'dung' ? 0 : muc[1].kl === 'khong' ? 2 : 1;
    return { d, muc };
  }

  /* ───────── ARMA: hợp lý cực đại chính xác bằng bộ lọc Kalman ───────── */
  // tham số tự do → hệ số luôn dừng/khả nghịch (Monahan 1984)
  function sangHeSo(x) {
    let a = [];
    for (let k = 0; k < x.length; k++) {
      const r = x[k] / Math.sqrt(1 + x[k] * x[k]), b = a.slice();
      for (let i = 0; i < k; i++) b[i] = a[i] - r * a[k - 1 - i];
      b.push(r); a = b;
    }
    return a;
  }

  /* Bộ lọc Kalman. Trả null nếu không tính được; luu=true thì giữ phần dư và
     trạng thái từng bước. Hàm này chạy hàng chục nghìn lần mỗi mã nên viết bằng
     mảng phẳng cấp sẵn (r ≤ 4), và ngừng cập nhật P khi đã tới trạng thái ổn định. */
  const _P = new Float64Array(16), _N = new Float64Array(16), _A = new Float64Array(16), _B = new Float64Array(16), _C = new Float64Array(16);
  function loc(w, phi, th, luu, mu) {
    const p = phi.length, q = th.length, r = Math.max(p, q + 1), n = w.length; mu = mu || 0;
    const ph = new Float64Array(r), R = new Float64Array(r), K = new Float64Array(r), a = new Float64Array(r);
    R[0] = 1; for (let i = 0; i < p; i++) ph[i] = phi[i]; for (let i = 0; i < q; i++) R[i + 1] = th[i];
    // P0 = tổng T^k RR' T'^k, cộng bằng phép nhân đôi
    let P = _P, N = _N;
    for (let i = 0; i < r; i++) for (let j = 0; j < r; j++) { P[i * r + j] = R[i] * R[j]; _A[i * r + j] = j === 0 ? ph[i] : 0; }
    for (let i = 0; i + 1 < r; i++) _A[i * r + i + 1] += 1;
    for (let it = 0; it < 60 && p; it++) {
      let mx = 0;
      for (let i = 0; i < r; i++) for (let j = 0; j < r; j++) { let t = 0; for (let k = 0; k < r; k++) t += _A[i * r + k] * P[k * r + j]; _B[i * r + j] = t; }
      for (let i = 0; i < r; i++) for (let j = 0; j < r; j++) { let t = 0; for (let k = 0; k < r; k++) t += _B[i * r + k] * _A[j * r + k]; _C[i * r + j] = t; }
      for (let i = 0; i < r * r; i++) { P[i] += _C[i]; const d = Math.abs(_C[i]); if (!(d <= mx)) mx = d; }
      if (!isFinite(mx)) return null;
      if (mx < 1e-13 * P[0]) break;
      for (let i = 0; i < r; i++) for (let j = 0; j < r; j++) { let t = 0; for (let k = 0; k < r; k++) t += _A[i * r + k] * _A[k * r + j]; _B[i * r + j] = t; }
      _A.set(_B);
    }
    if (!p) for (let i = r - 2; i >= 0; i--) for (let j = r - 2; j >= 0; j--) P[i * r + j] += P[(i + 1) * r + j + 1];
    let F = 1, on = false, S = 0, logF = 0, t = 0;
    const e = luu ? new Array(n) : null, st = luu ? [a.slice()] : null;
    for (; t < n; t++) {
      if (!on) {
        F = P[0]; if (!(F > 0) || !isFinite(F)) return null;
        for (let i = 0; i < r; i++) for (let j = 0; j < r; j++) _B[i * r + j] = ph[i] * P[j] + (i + 1 < r ? P[(i + 1) * r + j] : 0);
        for (let i = 0; i < r; i++) K[i] = _B[i * r] / F;
        let doi = 0;
        for (let i = 0; i < r; i++) for (let j = 0; j < r; j++) {
          const v = _B[i * r] * ph[j] + (j + 1 < r ? _B[i * r + j + 1] : 0) + R[i] * R[j] - K[i] * K[j] * F, d = Math.abs(v - P[i * r + j]);
          N[i * r + j] = v; if (d > doi) doi = d;
        }
        const T = P; P = N; N = T;
        if (doi < 1e-10) { on = true; if (!luu) { logF += Math.log(F) * (n - t); break; } }
      }
      const v = w[t] - mu - a[0], a0 = a[0];
      S += v * v / F; logF += Math.log(F);
      for (let i = 0; i < r; i++) a[i] = ph[i] * a0 + (i + 1 < r ? a[i + 1] : 0) + K[i] * v;
      if (luu) { e[t] = v / Math.sqrt(F); st.push(a.slice()); }
    }
    if (t < n) {                       // đoạn ổn định: F, K cố định nên chỉ còn vòng lặp vô hướng
      const p0 = ph[0], p1 = r > 1 ? ph[1] : 0, p2 = r > 2 ? ph[2] : 0, p3 = r > 3 ? ph[3] : 0, k0 = K[0], k1 = r > 1 ? K[1] : 0, k2 = r > 2 ? K[2] : 0, k3 = r > 3 ? K[3] : 0;
      let x0 = a[0], x1 = r > 1 ? a[1] : 0, x2 = r > 2 ? a[2] : 0, x3 = r > 3 ? a[3] : 0, ss = 0;
      for (; t < n; t++) { const v = w[t] - mu - x0, z = x0; ss += v * v; x0 = p0 * z + x1 + k0 * v; x1 = p1 * z + x2 + k1 * v; x2 = p2 * z + x3 + k2 * v; x3 = p3 * z + k3 * v; }
      S += ss / F;
    }
    const s2 = S / n, ll = -0.5 * n * (Math.log(2 * Math.PI) + 1 + Math.log(s2)) - 0.5 * logF;
    return isFinite(ll) ? { ll, s2, e, st, ph } : null;
  }

  // BFGS với đạo hàm số
  function toiUu(f, x0) {
    const k = x0.length; let x = x0.slice(), fx = f(x);
    if (!k) return { x, fx };
    const grad = y => y.map((_, i) => { const h = 1e-5 * (1 + Math.abs(y[i])), a = y.slice(), b = y.slice(); a[i] += h; b[i] -= h; return (f(a) - f(b)) / (2 * h); });
    let H = x.map((_, i) => x.map((_, j) => i === j ? 1 : 0)), g = grad(x), moi = true;
    for (let it = 0; it < 120; it++) {
      if (Math.max(...g.map(Math.abs)) < 1e-4) break;
      let d = H.map(r => -r.reduce((s, v, j) => s + v * g[j], 0)), dg = d.reduce((s, v, i) => s + v * g[i], 0);
      if (!(dg < 0)) { H = H.map((r, i) => r.map((_, j) => i === j ? 1 : 0)); d = g.map(v => -v); dg = -g.reduce((s, v) => s + v * v, 0); moi = true; }
      const dai = Math.sqrt(d.reduce((s, v) => s + v * v, 0));
      let b = Math.min(1, (moi ? 0.3 : 2) / dai), xn, fn, ok = false;
      for (let l = 0; l < 30; l++) { xn = x.map((v, i) => v + b * d[i]); fn = f(xn); if (fn <= fx + 1e-4 * b * dg) { ok = true; break; } b /= 2; }
      if (!ok) { if (moi) break; H = H.map((r, i) => r.map((_, j) => i === j ? 1 : 0)); moi = true; continue; }
      const gn = grad(xn), s = xn.map((v, i) => v - x[i]), yv = gn.map((v, i) => v - g[i]), sy = s.reduce((t, v, i) => t + v * yv[i], 0);
      if (sy > 1e-12) {
        if (moi) { const yy = yv.reduce((t, v) => t + v * v, 0); H = H.map((r, i) => r.map((_, j) => i === j ? sy / yy : 0)); }
        const Hy = H.map(r => r.reduce((t, v, j) => t + v * yv[j], 0)), yHy = yv.reduce((t, v, i) => t + v * Hy[i], 0);
        H = H.map((r, i) => r.map((v, j) => v + (1 + yHy / sy) * s[i] * s[j] / sy - (Hy[i] * s[j] + s[i] * Hy[j]) / sy)); moi = false;
      }
      const giam = fx - fn; x = xn; fx = fn; g = gn;
      if (giam < 1e-9 && !moi) break;
    }
    return { x, fx };
  }

  // w đã chia độ lệch chuẩn trước khi vào đây, nên mu cùng cỡ với tham số khác
  function tachThamSo(x, p, q, coMu) {
    return { phi: sangHeSo(x.slice(0, p)), th: sangHeSo(x.slice(p, p + q)).map(v => -v), mu: coMu ? x[p + q] : 0 };
  }
  function uocLuong(w, p, q, coMu, khoiDau) {
    const f = x => { const t = tachThamSo(x, p, q, coMu), r = loc(w, t.phi, t.th, false, t.mu); return r ? -r.ll : 1e10; };
    let tot = null;
    for (const x0 of khoiDau) { const r = toiUu(f, x0); if (!tot || r.fx < tot.fx) tot = r; }
    const t = tachThamSo(tot.x, p, q, coMu), k = p + q + (coMu ? 1 : 0) + 1;
    return { p, q, x: tot.x, ...t, ll: -tot.fx, aic: 2 * tot.fx + 2 * k, bic: 2 * tot.fx + Math.log(w.length) * k, k };
  }

  function luoi(w, coMu) {
    const bang = {}, mu0 = coMu ? [tb(w)] : [];
    for (let tong = 0; tong <= 6; tong++) for (let p = 0; p <= 3; p++) {
      const q = tong - p; if (q < 0 || q > 3) continue;
      const kd = [new Array(p + q).fill(0).concat(mu0)];
      // đi tiếp từ mô hình nhỏ hơn: nhờ vậy mô hình lớn không bao giờ kém mô hình con
      const tr = bang[(p - 1) + ',' + q], tr2 = bang[p + ',' + (q - 1)];
      if (tr) kd.push(tr.x.slice(0, p - 1).concat([0.05], tr.x.slice(p - 1)));
      if (tr2) kd.push(tr2.x.slice(0, p + q - 1).concat([0.05], tr2.x.slice(p + q - 1)));
      if (p && q) for (const dau of [1, -1]) { const x = new Array(p + q).fill(0).concat(mu0); x[0] = dau; x[p] = dau * 0.8; kd.push(x); }
      // cặp nghiệm phức (dao động có chu kỳ) hay là chỗ tối ưu thật khi p, q ≥ 2:
      // chấm nhanh một lưới nhỏ, chỉ tối ưu từ điểm tốt nhất cho đỡ tốn giờ
      if (p > 1 && q > 1) {
        let tot = null;
        for (let g = -2; g <= 2.01; g += 0.25) for (const [u, v] of [[-2.5, -1.8], [-1.2, -0.9]]) {
          const x = new Array(p + q).fill(0).concat(mu0); x[0] = x[p] = g; x[1] = u; x[p + 1] = v;
          const t = tachThamSo(x, p, q, coMu), r = loc(w, t.phi, t.th, false, t.mu);
          if (r && (!tot || r.ll > tot.ll)) tot = { ll: r.ll, x };
        }
        if (tot) kd.push(tot.x);
      }
      bang[p + ',' + q] = uocLuong(w, p, q, coMu, kd);
    }
    return Object.values(bang).sort((a, b) => a.aic - b.aic);
  }

  /* ───────── chẩn đoán phần dư ───────── */
  function acf(x, L) {
    const m = tb(x), c = []; let c0 = 0; for (const v of x) c0 += (v - m) ** 2;
    for (let l = 1; l <= L; l++) { let s = 0; for (let t = l; t < x.length; t++) s += (x[t] - m) * (x[t - l] - m); c.push(s / c0); }
    return c;
  }
  function pacf(x, L) {              // Durbin–Levinson
    const r = acf(x, L), o = []; let a = [];
    for (let k = 1; k <= L; k++) {
      let t = r[k - 1], m = 1; for (let j = 0; j < k - 1; j++) { t -= a[j] * r[k - 2 - j]; m -= a[j] * r[j]; }
      const c = t / m, b = a.map((v, j) => v - c * a[k - 2 - j]); b.push(c); a = b; o.push(c);
    }
    return o;
  }
  function ljungBox(e, L, soHeSo) {
    const n = e.length, r = acf(e, L); let Q = 0;
    r.forEach((v, i) => { Q += v * v / (n - i - 1); }); Q *= n * (n + 2);
    return { tk: Q, p: chi2sf(Q, L - soHeSo) };
  }
  function jarqueBera(e) {
    const n = e.length, m = tb(e); let a = 0, b = 0, c = 0;
    for (const v of e) { const d = v - m; a += d * d; b += d ** 3; c += d ** 4; }
    a /= n; const lech = b / n / a ** 1.5, nhon = c / n / (a * a), tk = n / 6 * (lech ** 2 + (nhon - 3) ** 2 / 4);
    return { tk, p: Math.exp(-tk / 2), lech, nhon };
  }
  function archLM(e, L) {
    const s = e.map(v => v * v), y = s.slice(L), X = [];
    for (let l = 1; l <= L; l++) X.push(s.slice(L - l, s.length - l));
    const r = ols(X, y); return r ? { tk: r.n * r.r2, p: chi2sf(r.n * r.r2, L) } : { tk: NaN, p: NaN };
  }

  /* Chọn bậc: trong các mô hình AIC chênh < 2 so với tốt nhất lấy cái ít tham số
     nhất; phần dư còn tự tương quan thì thử tiếp theo thứ tự AIC. Không cái nào
     qua được thì vẫn trả mô hình AIC, nhưng dat=false để trang nói thẳng. */
  function chonBac(w0, coMu) {
    const tl = Math.sqrt(tb(w0.map(v => v * v)) - (coMu ? tb(w0) ** 2 : 0)) || 1, w = Float64Array.from(w0, v => v / tl);
    const ds = luoi(w, coMu), gan = ds.filter(m => m.aic - ds[0].aic < 2).sort((a, b) => a.k - b.k || a.aic - b.aic);
    const thu = gan.concat(ds.filter(m => !gan.includes(m)));
    const xet = m => {
      const L = loc(w, m.phi, m.th, true, m.mu);
      m.lb10 = ljungBox(L.e, 10, m.p + m.q); m.lb20 = ljungBox(L.e, 20, m.p + m.q);
      m.dat = m.lb10.p > 0.05 && m.lb20.p > 0.05; return m;
    };
    let chon = xet(thu[0]), doi = false;
    if (!chon.dat) for (let i = 1; i < thu.length; i++) if (xet(thu[i]).dat) { chon = thu[i]; doi = true; break; }
    // trả mọi thứ về thang của chuỗi gốc
    const lech = w.length * Math.log(tl);
    const ra = ds.map(m => ({ p: m.p, q: m.q, phi: m.phi, th: m.th, mu: m.mu * tl, k: m.k, ll: m.ll - lech, aic: m.aic + 2 * lech, bic: m.bic + 2 * lech, lb10: m.lb10, lb20: m.lb20, dat: m.dat }));
    return { chon: ra[ds.indexOf(chon)], doi, bang: ra };
  }

  // sai số chuẩn của hệ số từ ma trận Hessian số
  function saiSoChuan(w, m, coMu) {
    const tl = Math.sqrt(tb(w.map(v => v * v))), u = w.map(v => v / tl);
    const x0 = m.phi.concat(m.th, coMu ? [m.mu / tl] : []), k = x0.length; if (!k) return [];
    const f = x => { const mu = coMu ? x[k - 1] : 0, r = loc(u, x.slice(0, m.p), x.slice(m.p, m.p + m.q), false, mu); return r ? r.ll : NaN; };
    const h = 1e-4, H = x0.map(() => new Array(k)), d = (i, a, j, b) => { const x = x0.slice(); x[i] += a; x[j] += b; return f(x); };
    for (let i = 0; i < k; i++) for (let j = i; j < k; j++) H[i][j] = H[j][i] = -(d(i, h, j, h) - d(i, h, j, -h) - d(i, -h, j, h) + d(i, -h, j, -h)) / (4 * h * h);
    const V = H.flat().every(isFinite) ? nghichDao(H) : null;
    return x0.map((v, i) => {
      const se = V && V[i][i] > 0 ? Math.sqrt(V[i][i]) : null, ten = i < m.p ? 'AR' + (i + 1) : i < m.p + m.q ? 'MA' + (i - m.p + 1) : 'Trung bình';
      const s = i >= m.p + m.q ? tl : 1;
      return { ten, v: v * s, se: se == null ? null : se * s, p: se == null ? null : p2phia(v / se) };
    });
  }

  // mô-đun nghiệm nhỏ nhất của 1 - c1 z - c2 z² - … (phải > 1)
  function nghiemNhoNhat(c) {
    const a = c.slice(); while (a.length && Math.abs(a[a.length - 1]) < 1e-10) a.pop();
    const k = a.length; if (!k) return null;
    // nghiệm của đa thức đảo z^k - c1 z^(k-1) - … ; mô-đun lớn nhất → 1/|.|
    let z = Array.from({ length: k }, (_, i) => { const g = 0.4 + 2 * Math.PI * i / k; return [0.9 * Math.cos(g), 0.9 * Math.sin(g)]; });
    const nh = (x, y) => [x[0] * y[0] - x[1] * y[1], x[0] * y[1] + x[1] * y[0]];
    for (let it = 0; it < 300; it++) z = z.map((zi, i) => {
      let t = [1, 0], m = [1, 0]; for (const cj of a) { t = nh(t, zi); t[0] -= cj; }
      z.forEach((zj, j) => { if (j !== i) m = nh(m, [zi[0] - zj[0], zi[1] - zj[1]]); });
      const D = m[0] ** 2 + m[1] ** 2 || 1e-300; return [zi[0] - (t[0] * m[0] + t[1] * m[1]) / D, zi[1] - (t[1] * m[0] - t[0] * m[1]) / D];
    });
    return 1 / Math.max(...z.map(v => Math.hypot(v[0], v[1])));
  }

  /* ───────── dự báo ───────── */
  // độ lệch chuẩn dự báo 1..h bước của chuỗi GỐC (đã cộng dồn d lần)
  function heSoCong(m, d, h) {
    let psi = [1];
    for (let j = 1; j < h; j++) { let v = m.th[j - 1] || 0; for (let i = 0; i < m.p && i < j; i++) v += m.phi[i] * psi[j - 1 - i]; psi.push(v); }
    for (let k = 0; k < d; k++) { let c = 0; psi = psi.map(v => (c += v)); }
    return psi;
  }
  const doLech = (m, d, s2, h) => { let s = 0; return heSoCong(m, d, h).map(v => Math.sqrt(s2 * (s += v * v))); };

  /* GARCH(1,1) trên phần dư: phương sai phiên sau = om + al·(sốc phiên này)² + be·(phương sai phiên này).
     Ước lượng hợp lý cực đại, tối ưu bằng Nelder–Mead trên tham số đã đổi biến để luôn al + be < 1. */
  function garch(e) {
    const n = e.length, v0 = tb(e.map(x => x * x)), u = Float64Array.from(e, x => x * x / v0), lg = x => 1 / (1 + Math.exp(-x));
    const ts = x => { const b = 0.9995 * lg(x[0]), al = b * lg(x[1]); return { al, be: b - al, om: Math.exp(x[2]) * (1 - b) }; };
    const f = x => {
      const { al, be, om } = ts(x); let h = 1, s = 0;
      for (let t = 0; t < n; t++) { if (t) h = om + al * u[t - 1] + be * h; s += Math.log(h) + u[t] / h; }
      return isFinite(s) ? s / 2 : 1e10;
    };
    const diem = x => ({ x, f: f(x) }); let tot = null;
    for (const x0 of [[3, -2, 0], [1, -1, 0], [5, -3, 0]]) {
      let S = [x0, ...x0.map((_, i) => x0.map((v, j) => i === j ? v + 0.5 : v))].map(diem);
      for (let it = 0; it < 400; it++) {
        S.sort((a, b) => a.f - b.f); if (S[3].f - S[0].f < 1e-8) break;
        const c = x0.map((_, j) => (S[0].x[j] + S[1].x[j] + S[2].x[j]) / 3), di = k => diem(c.map((v, j) => v + k * (S[3].x[j] - v))), r = di(-1);
        if (r.f < S[0].f) { const g = di(-2); S[3] = g.f < r.f ? g : r; }
        else if (r.f < S[2].f) S[3] = r;
        else {
          const k = di(r.f < S[3].f ? -0.5 : 0.5);
          if (k.f < Math.min(r.f, S[3].f)) S[3] = k; else S = S.map((p, i) => i ? diem(p.x.map((v, j) => (v + S[0].x[j]) / 2)) : p);
        }
      }
      S.sort((a, b) => a.f - b.f); if (!tot || S[0].f < tot.f) tot = S[0];
    }
    const t = ts(tot.x); return { al: t.al, be: t.be, om: t.om * v0, v0 };
  }
  // phương sai có điều kiện: phần tử t là dự báo cho phiên t khi đã biết tới t-1
  function chuoiPhuongSai(g, e) { const h = [g.v0]; for (let t = 1; t <= e.length; t++) h.push(g.om + g.al * e[t - 1] ** 2 + g.be * h[t - 1]); return h; }

  /* Độ lệch chuẩn dùng để vẽ vùng: TRỘN mức cố định (trung bình dài hạn) với GARCH.
     Đo 08/12/2026 trên 214 mã, hai năm liên tiếp: GARCH thuần hơn rõ ở năm gần nhất
     nhưng kém ở năm trước, vì lúc yên nó thu vùng quá hẹp rồi dính cú sốc. Trộn đều
     thì tầm 5 phiên hơn mức cố định ở CẢ HAI năm; tầm 20 phiên thì không chắc hơn.
     Nên: trọng số GARCH 1/2 tới phiên 5, giảm dần về 0 ở phiên 20. */
  const trongSo = b => b <= 5 ? 0.5 : Math.max(0, 0.5 * (20 - b) / 15);
  function doLechTron(psi, s2, g, h1) {
    const bg = g.al + g.be, vb = g.om / (1 - bg), o = []; let tong = 0, truoc = 0;
    for (let b = 1; b <= psi.length; b++) {
      tong += psi[b - 1] ** 2; let v = 0, mu = 1;
      for (let j = 0; j < b; j++) { v += psi[b - 1 - j] ** 2 * (vb + mu * (h1 - vb)); mu *= bg; }
      const w = trongSo(b); truoc = Math.max(truoc, w * v + (1 - w) * s2 * tong);   // càng xa không được hẹp lại
      o.push(Math.sqrt(truoc));
    }
    return o;
  }
  // đường dự báo từ trạng thái a (sau phiên cuối đã biết), y = chuỗi gốc tới phiên đó
  function duongDuBao(a, ph, mu, d, y1, y2, h) {
    let x = Array.from(a), cap = y1, doc = y1 - y2; const r = x.length, o = [];
    for (let j = 0; j < h; j++) {
      const w = x[0] + mu, x0 = x[0];
      if (d === 0) cap = w; else if (d === 1) cap += w; else { doc += w; cap += doc; }
      o.push(cap);
      x = x.map((_, i) => ph[i] * x0 + (i + 1 < r ? x[i + 1] : 0));
    }
    return o;
  }
  const saiPhanD = (y, d) => { let w = y; for (let i = 0; i < d; i++) w = saiPhan(w); return w; };

  // Diebold–Mariano hai phía, có hiệu chỉnh mẫu nhỏ; phương sai dài hạn Bartlett
  function dieboldMariano(e1, e2, h) {
    const d = e1.map((v, i) => v * v - e2[i] * e2[i]), n = d.length, m = tb(d);
    const g = l => { let s = 0; for (let t = l; t < n; t++) s += (d[t] - m) * (d[t - l] - m); return s / n; };
    let v = g(0); if (v < 1e-30) return null;
    const L = Math.max(h - 1, Math.floor(Math.pow(n, 1 / 3))); for (let l = 1; l <= L; l++) v += 2 * (1 - l / (L + 1)) * g(l);
    const tk = m / Math.sqrt(v / n) * Math.sqrt((n + 1 - 2 * h + h * (h - 1) / n) / n);
    return { tk, p: p2phia(tk) };
  }

  /* Backtest cuốn chiếu. d, bậc và hệ số CHỈ lấy từ đoạn học — nếu chọn bậc trên
     cả chuỗi rồi mới thử thì mô hình đã nhìn trước đáp án. Mỗi phiên nạp thêm giá
     thật rồi dự báo tiếp, giống lúc dùng thật. */
  function backtest(y, h) {
    const n = y.length, nT = Math.max(60, Math.floor(n * 0.2)), hoc = y.slice(0, n - nT);
    const { d } = chonD(hoc), coMu = d === 0, wh = saiPhanD(hoc, d), m = chonBac(wh, coMu).chon;
    const s2 = loc(wh.map(v => v - m.mu), m.phi, m.th).s2, sdCu = doLech(m, d, s2, h), psi = heSoCong(m, d, h);
    const L = loc(saiPhanD(y, d).map(v => v - m.mu), m.phi, m.th, true);
    const g = garch(L.e.slice(0, wh.length)), hs = chuoiPhuongSai(g, L.e);   // GARCH cũng chỉ học từ đoạn học
    const do_ = b => {                         // đo ở tầm b bước
      const em = [], en = [], pb = psi.slice(0, b), wk = [0, 0]; let dung = 0, coHuong = 0, t80 = 0, t95 = 0, cu95 = 0;
      for (let t = n - nT - 1; t + b < n; t++) {
        const fc = duongDuBao(L.st[t + 1 - d], L.ph, m.mu, d, y[t], y[t - 1], b)[b - 1], that = y[t + b], e = that - fc;
        em.push(e); en.push(that - y[t]);
        const sd = doLechTron(pb, s2, g, hs[t + 1 - d])[b - 1], ae = Math.abs(e);
        if (ae <= Z80 * sd) t80++; if (ae <= Z95 * sd) t95++; if (ae <= Z95 * sdCu[b - 1]) cu95++;
        // điểm Winkler: bề rộng vùng + tiền phạt khi giá lọt ra ngoài, thấp là tốt
        [sd, sdCu[b - 1]].forEach((x, i) => { wk[i] += 2 * Z95 * x + 40 * Math.max(0, ae - Z95 * x); });
        const hm = fc - y[t], ht = that - y[t];
        if (Math.abs(hm) > 1e-9 && Math.abs(ht) > 1e-9) { coHuong++; if (hm * ht > 0) dung++; }
      }
      const rm = a => Math.sqrt(tb(a.map(v => v * v))), ma = a => tb(a.map(Math.abs)), k = em.length;
      const ty = rm(em) / rm(en), dm = dieboldMariano(em, en, b);
      const trung = d === 1 && !m.p && !m.q;
      return { buoc: b, n: k, rmse: rm(em), rmse0: rm(en), mae: ma(em), mae0: ma(en), ty, dm: trung ? null : dm, huong: coHuong ? dung / coHuong : null, t80: t80 / k, t95: t95 / k, cu95: cu95 / k, wk: wk.map(x => x / k),
        kq: trung ? 'trung' : dm && dm.p < 0.05 ? (ty < 1 ? 'thang' : 'thua') : 'ngang' };
    };
    return { nT, d, p: m.p, q: m.q, mot: do_(1), h: do_(h) };
  }

  /* ───────── trọn quy trình cho một chuỗi giá ───────── */
  function phanTich(gia, h, gon) {
    if (gia.length < 250) throw new Error('chỉ có ' + gia.length + ' phiên, cần ít nhất 250');
    const y = gia.map(Math.log), n = y.length;
    let dung = 0; for (let i = n - 250; i < n; i++) if (i > 0 && gia[i] === gia[i - 1]) dung++;
    if (dung > 125) throw new Error('giá đứng yên ' + dung + '/250 phiên gần nhất, thanh khoản quá thấp để mô hình hoá');
    const kd = chonD(y), d = kd.d, coMu = d === 0, w = saiPhanD(y, d);
    const cb = chonBac(w, coMu), m = cb.chon, L = loc(w.map(v => v - m.mu), m.phi, m.th, true);
    const g = garch(L.e), h1 = chuoiPhuongSai(g, L.e)[L.e.length], sd = doLechTron(heSoCong(m, d, h), L.s2, g, h1);
    const diem = duongDuBao(L.st[w.length], L.ph, m.mu, d, y[n - 1], y[n - 2], h);
    const dubao = diem.map((v, i) => ({ b: i + 1, giua: Math.exp(v), l80: Math.exp(v - Z80 * sd[i]), u80: Math.exp(v + Z80 * sd[i]), l95: Math.exp(v - Z95 * sd[i]), u95: Math.exp(v + Z95 * sd[i]) }));
    const r = { n, h, d, p: m.p, q: m.q, coMu, aic: m.aic, bic: m.bic, s2: L.s2, dat: m.dat, doi: cb.doi, lb10: m.lb10, lb20: m.lb20,
      jb: jarqueBera(L.e), arch: archLM(L.e, 10), kd: kd.muc, dubao, bt: backtest(y, h), cuoi: gia[n - 1],
      garch: { al: g.al, be: g.be, nay: Math.sqrt(h1), tb: Math.sqrt(L.s2) } };
    if (!gon) {
      r.heSo = saiSoChuan(w, m, coMu);
      r.nghiemAR = nghiemNhoNhat(m.phi); r.nghiemMA = nghiemNhoNhat(m.th.map(v => -v));
      r.bang = cb.bang.map(b => ({ p: b.p, q: b.q, aic: b.aic, bic: b.bic }));
      r.acfW = acf(w, 20); r.pacfW = pacf(w, 20); r.acfE = acf(L.e, 20); r.nW = w.length;
      const s = Math.sqrt(L.s2); r.e = L.e.map(v => v / s);
    }
    return r;
  }

  const API = { phanTich, adf, kpss, chonD, chonBac, loc, saiSoChuan, ljungBox, jarqueBera, archLM, acf, pacf, saiPhan, doLech, duongDuBao, backtest, nghiemNhoNhat, garch, chuoiPhuongSai };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else goc.ARIMA = API;

  // chạy trong Web Worker: nhận {id, gia, h, gon}, trả {id, kq} hoặc {id, loi}
  if (typeof WorkerGlobalScope !== 'undefined' && goc instanceof WorkerGlobalScope) goc.onmessage = ev => {
    const { id, gia, h, gon } = ev.data;
    try { goc.postMessage({ id, kq: phanTich(gia, h, gon) }); } catch (e) { goc.postMessage({ id, loi: String(e && e.message || e) }); }
  };
})(typeof self !== 'undefined' ? self : globalThis);
