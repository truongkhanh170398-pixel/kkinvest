/* Gỡ tên tổ chức và lời khuyến nghị khỏi dữ liệu trước khi ghi ra file cho web.
 *
 * Vì sao phải là một module dùng chung: lần đầu tôi dọn bằng script chạy một
 * lần, nên job tự động hàng tuần sinh lại dữ liệu là tên nguồn quay về hết.
 * Đặt ở đây để cả quet-aas.js lẫn phan-tich-aas.js cùng gọi, dọn ngay lúc ghi.
 *
 * Giữ lại NGÀY: ngày không phải nguồn, mà bỏ đi thì đọc mấy con số dự phóng
 * ngược nhau sẽ không biết cái nào mới hơn.
 */
const TEN = ['AAS Research', 'AAS', 'Mirae Asset', 'Mirae', 'Vietcap', 'VDSC', 'VCBS', 'TCBS',
  'ACBS', 'NHSV', 'BSC', 'SSI Research', 'SSI', 'MBS', 'SHS', 'VNDirect', 'KBSV', 'FPTS',
  'Agriseco', 'PHS', 'BVSC', 'DSC', 'Yuanta', 'MASVN', 'VPBankS', 'TPS', 'CSI',
  'Rồng Việt', 'Bản Việt'];

const nhom = TEN.map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
// cờ i là bắt buộc: "(MIRAE)" viết hoa từng lọt lưới vì thiếu nó
const reNgoac = new RegExp('\\((?:' + nhom + ')\\)\\s*', 'gi');
const reTruocNgoac = new RegExp('\\b(?:' + nhom + ')\\s*(?=\\()', 'gi');
const reDan = new RegExp('\\b(?:[Tt]heo|của|bởi)\\s+(?:' + nhom + ')\\b[,:]?\\s*', 'gi');
const reTen = new RegExp('\\b(?:' + nhom + ')\\b[,:]?\\s*', 'gi');
// cả mệnh đề khuyến nghị, không chỉ cái tên đứng trước nó
const reKhuyenNghi = new RegExp('(?:' + nhom + ')?\\s*khuyến nghị[^.;]*[.;]?', 'gi');

function don(s) {
  if (s == null) return s;
  let r = String(s)
    .replace(reKhuyenNghi, '')
    .replace(reNgoac, '')
    .replace(reTruocNgoac, '')
    .replace(reDan, '')
    .replace(reTen, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^\s*[;,.\-–]\s*/, '')
    .replace(/\s+([;,.])/g, '$1')
    .trim();
  // "(07/11) dự báo…" đọc cụt — đưa ngày ra đầu câu cho gọn
  r = r.replace(/^\((\d{1,2}\/\d{1,2}(?:\/\d{4})?)\)\s*/, '$1 — ');
  if (r) r = r.charAt(0).toUpperCase() + r.slice(1);
  return r;
}

/** Dọn mọi chuỗi trong một đối tượng/mảng, giữ nguyên cấu trúc. */
function donSau(v) {
  if (typeof v === 'string') return don(v);
  if (Array.isArray(v)) return v.map(donSau).filter(x => x !== '');
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) {
      if (k === 'nguon' || k === 'link') continue;   // không ghi nguồn ra file cho web
      o[k] = donSau(v[k]);
    }
    return o;
  }
  return v;
}

/** Còn sót tên nào không — dùng để tự kiểm sau khi ghi. */
function conSot(s) {
  return new RegExp('\\b(?:' + nhom + ')\\b', 'i').test(String(s));
}

module.exports = { don, donSau, conSot };
