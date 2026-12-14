/* Tuyết rơi mùa Giáng sinh cho mọi trang KKINVEST.
 *
 * - Chỉ chạy từ 1/12 tới hết 6/1 (giờ Việt Nam), qua mùa tự thôi, không phải gỡ.
 * - Nút ❄ góc dưới trái (cạnh nút ⓘ) để tắt/bật; lựa chọn nhớ trong trình duyệt.
 * - Vẽ trên một canvas phủ cả trang nhưng pointer-events:none, nên bấm vẫn xuyên qua.
 *   Bông nhỏ và mờ để không che số liệu.
 * - Tab ẩn thì dừng hẳn; máy đặt "giảm chuyển động" thì mặc định không chạy.
 */
(function () {
  if (window.__tuyetRoi) return; window.__tuyetRoi = true;

  var vn = new Date(Date.now() + 7 * 3600e3), thang = vn.getUTCMonth() + 1, ngay = vn.getUTCDate();
  if (!(thang === 12 || (thang === 1 && ngay <= 6))) return;

  var K = 'tuyet_roi';
  var giam = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var bat;
  try { var luu = localStorage.getItem(K); bat = luu ? luu === 'bat' : !giam; } catch (e) { bat = !giam; }

  var css = document.createElement('style');
  css.textContent =
    '#tuyetCanvas{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:9990}' +
    '#btnTuyet{position:fixed;left:52px;bottom:16px;z-index:9997;width:30px;height:30px;border-radius:50%;' +
      'border:1px solid #1c2740;background:#0e1525;color:#8fb4ff;font:14px "Segoe UI",system-ui,sans-serif;' +
      'cursor:pointer;line-height:1;padding:0;opacity:.6;transition:opacity .15s}' +
    '#btnTuyet:hover,#btnTuyet:focus-visible{opacity:1;border-color:#8fb4ff}' +
    '#btnTuyet.tat{color:#5d6b8c;opacity:.45}' +
    '@media(max-width:560px){#btnTuyet{left:60px;bottom:8px;width:44px;height:44px;font-size:17px}}';
  document.head.appendChild(css);

  var nut = document.createElement('button');
  nut.id = 'btnTuyet'; nut.type = 'button'; nut.textContent = '❄';
  document.body.appendChild(nut);

  var cv = null, ctx = null, bong = [], sao = [], W = 0, H = 0, dpr = 1, khung = 0, truoc = 0;

  function taoBong(o, dau) {
    var r = Math.random();
    o.x = Math.random() * W;
    o.y = dau ? Math.random() * H : -10;
    o.r = 0.8 + r * r * 2.4;                       // phần lớn là bông nhỏ, vài bông to
    o.vy = 18 + o.r * 14 + Math.random() * 10;     // bông to rơi nhanh hơn (px/giây)
    o.lac = 0.4 + Math.random() * 0.9;             // tần số lắc ngang
    o.bien = 8 + Math.random() * 22;               // biên độ lắc
    o.pha = Math.random() * 6.283;
    o.a = 0.35 + Math.random() * 0.45;
    return o;
  }
  function doCo() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var can = Math.min(W < 560 ? 45 : 110, Math.round(W * H / 11000));
    while (bong.length < can) bong.push(taoBong({}, true));
    bong.length = can;
    sao = [];
    for (var i = 0; i < Math.round(can / 18) + 2; i++)
      sao.push({ x: Math.random() * W, y: Math.random() * H * 0.7, s: 4 + Math.random() * 5, pha: Math.random() * 6.283, toc: 0.6 + Math.random() * 1.2 });
  }
  function veSao(s, t) {
    var a = 0.15 + 0.55 * Math.pow(Math.max(0, Math.sin(t * s.toc + s.pha)), 3);   // lấp lánh: sáng vụt rồi tắt
    if (a < 0.17) return;
    ctx.strokeStyle = 'rgba(230,240,255,' + a + ')'; ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(s.x - s.s, s.y); ctx.lineTo(s.x + s.s, s.y);
    ctx.moveTo(s.x, s.y - s.s); ctx.lineTo(s.x, s.y + s.s);
    var c = s.s * 0.45;
    ctx.moveTo(s.x - c, s.y - c); ctx.lineTo(s.x + c, s.y + c);
    ctx.moveTo(s.x - c, s.y + c); ctx.lineTo(s.x + c, s.y - c);
    ctx.stroke();
  }
  function ve(now) {
    khung = requestAnimationFrame(ve);
    if (now - truoc < 33) return;                  // ~30 khung/giây là đủ mượt, đỡ tốn pin
    var dt = Math.min(0.1, (now - truoc) / 1000); truoc = now;
    var t = now / 1000;
    ctx.clearRect(0, 0, W, H);
    for (var i = 0; i < sao.length; i++) veSao(sao[i], t);
    ctx.fillStyle = '#ffffff';
    for (var j = 0; j < bong.length; j++) {
      var b = bong[j];
      b.y += b.vy * dt;
      if (b.y > H + 10) taoBong(b, false);
      var x = b.x + Math.sin(t * b.lac + b.pha) * b.bien;
      ctx.globalAlpha = b.a;
      ctx.beginPath(); ctx.arc(x, b.y, b.r, 0, 6.283); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  function chay() {
    if (!cv) {
      cv = document.createElement('canvas'); cv.id = 'tuyetCanvas'; cv.setAttribute('aria-hidden', 'true');
      document.body.appendChild(cv); ctx = cv.getContext('2d'); doCo();
    }
    cv.style.display = '';
    if (!khung && !document.hidden) { truoc = performance.now(); khung = requestAnimationFrame(ve); }
  }
  function dung() { if (khung) cancelAnimationFrame(khung); khung = 0; }
  function capNhat() {
    nut.classList.toggle('tat', !bat);
    nut.title = bat ? 'Tắt tuyết rơi' : 'Bật tuyết rơi';
    nut.setAttribute('aria-label', nut.title); nut.setAttribute('aria-pressed', String(bat));
    if (bat) chay(); else { dung(); if (cv) cv.style.display = 'none'; }
  }

  nut.onclick = function () { bat = !bat; try { localStorage.setItem(K, bat ? 'bat' : 'tat'); } catch (e) {} capNhat(); };
  document.addEventListener('visibilitychange', function () { if (document.hidden) dung(); else if (bat) chay(); });
  var hen; addEventListener('resize', function () { clearTimeout(hen); hen = setTimeout(function () { if (cv) doCo(); }, 150); });
  capNhat();
})();
