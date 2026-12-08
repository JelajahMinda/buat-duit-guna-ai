/**
 * Buat Duit Guna AI — checkout Billplz melalui Google Apps Script.
 *
 * Aliran:
 *   1. Landing page POST {action:"create", name, email, mobile}  -> createBill_() -> pulangkan URL bil Billplz
 *   2. Billplz POST callback (x-www-form-urlencoded + x_signature) -> handleCallback_()
 *      -> sahkan X-Signature -> semak bil melalui API -> catat dalam Sheet -> emel PDF
 *   3. Halaman terima-kasih.html GET ?action=status&id=BILL_ID -> status bayaran (tiada data peribadi)
 *
 * Semua tetapan rahsia disimpan dalam Script Properties (lihat SETUP.md), BUKAN dalam kod.
 */

const PROPS = PropertiesService.getScriptProperties();
const SHEET_NAME = 'Pesanan';
const HEADERS = ['Masa', 'Bill ID', 'Nama', 'Emel', 'Telefon', 'Status', 'Dibayar pada', 'Ebook dihantar'];
const COL = { time: 1, bill: 2, name: 3, email: 4, mobile: 5, status: 6, paidAt: 7, sent: 8 };

// ---------- Pintu masuk web app ----------

function doPost(e) {
  try {
    // Callback Billplz datang sebagai borang dengan x_signature
    if (e && e.parameter && e.parameter.x_signature) return handleCallback_(e.parameter);

    let data;
    try { data = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'Permintaan tidak sah.' }); }
    if (data.action === 'create') return createBill_(data);
    return json_({ ok: false, error: 'Tindakan tidak dikenali.' });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: 'Ralat pelayan. Sila cuba lagi sebentar.' });
  }
}

function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    if (p.action === 'status' && /^[A-Za-z0-9_-]{4,40}$/.test(p.id || '')) {
      const bill = getBill_(p.id);
      const valid = bill && bill.collection_id === cfg_('BILLPLZ_COLLECTION_ID');
      return json_({ ok: !!valid, paid: !!(valid && bill.paid), state: valid ? bill.state : 'unknown' });
    }
    return json_({ ok: true, service: 'Buat Duit Guna AI checkout' });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: 'Ralat pelayan.' });
  }
}

// ---------- Cipta bil ----------

function createBill_(data) {
  const name = String(data.name || '').trim().slice(0, 100);
  const email = String(data.email || '').trim().toLowerCase().slice(0, 120);
  const mobile = normaliseMobile_(data.mobile);

  if (name.length < 2) return json_({ ok: false, error: 'Sila isi nama penuh.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json_({ ok: false, error: 'Alamat emel tidak sah.' });
  if (data.mobile && !mobile) return json_({ ok: false, error: 'Nombor telefon tidak sah.' });

  const payload = {
    collection_id: cfg_('BILLPLZ_COLLECTION_ID'),
    email: email,
    name: name,
    amount: cfg_('PRICE_CENTS'),            // harga ditetapkan di pelayan, bukan dari pelayar
    description: 'Ebook Buat Duit Guna AI',
    callback_url: cfg_('WEBAPP_URL'),
    redirect_url: cfg_('REDIRECT_URL'),
    reference_1_label: 'Produk',
    reference_1: 'Ebook Buat Duit Guna AI'
  };
  if (mobile) payload.mobile = mobile;

  const res = UrlFetchApp.fetch(apiBase_() + '/bills', {
    method: 'post',
    headers: { Authorization: authHeader_() },
    payload: payload,
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  const body = safeJson_(res.getContentText());
  if (code !== 200 || !body || !body.url) {
    console.error('Billplz create gagal', code, res.getContentText());
    return json_({ ok: false, error: 'Tidak dapat mencipta bil pembayaran. Sila cuba lagi.' });
  }

  withLock_(() => {
    sheet_().appendRow([new Date(), body.id, name, email, mobile || '', body.state || 'due', '', '']);
  });
  return json_({ ok: true, url: body.url });
}

// ---------- Callback Billplz ----------

function handleCallback_(params) {
  if (!verifySignature_(params, cfg_('BILLPLZ_XSIGNATURE'))) {
    console.warn('X-Signature tidak sah untuk bil', params.id);
    return text_('invalid signature');
  }

  // Jangan percaya data callback sahaja: semak semula bil terus dengan API Billplz
  const bill = getBill_(params.id);
  if (!bill || bill.collection_id !== cfg_('BILLPLZ_COLLECTION_ID')) return text_('unknown bill');

  withLock_(() => {
    const sh = sheet_();
    let row = findRow_(sh, bill.id);
    if (!row) {
      sh.appendRow([new Date(), bill.id, bill.name, bill.email, bill.mobile || '', '', '', '']);
      row = sh.getLastRow();
    }
    const paidOk = bill.paid === true && String(bill.paid_amount || bill.amount) === String(cfg_('PRICE_CENTS'));
    sh.getRange(row, COL.status).setValue(paidOk ? 'paid' : (bill.paid ? 'paid (jumlah tidak sepadan)' : bill.state));
    if (bill.paid_at) sh.getRange(row, COL.paidAt).setValue(bill.paid_at);

    const alreadySent = sh.getRange(row, COL.sent).getValue();
    if (paidOk && !alreadySent) {
      sendEbook_(bill.email, bill.name);
      sh.getRange(row, COL.sent).setValue(new Date());
    }
  });
  return text_('OK');
}

/**
 * X-Signature Billplz: ambil semua medan kecuali x_signature, gabung kunci+nilai,
 * susun menaik (tidak sensitif huruf), sambung dengan "|", HMAC-SHA256 hex.
 */
function verifySignature_(params, key) {
  const given = String(params.x_signature || '');
  const parts = Object.keys(params)
    .filter(k => k !== 'x_signature')
    .map(k => k + (params[k] == null ? '' : params[k]));
  parts.sort((a, b) => {
    const x = a.toLowerCase(), y = b.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  });
  const raw = Utilities.computeHmacSha256Signature(parts.join('|'), key, Utilities.Charset.UTF_8);
  const hex = raw.map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
  if (hex.length !== given.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

// ---------- Penghantaran ebook ----------

function sendEbook_(email, name) {
  const pdf = DriveApp.getFileById(cfg_('PDF_FILE_ID')).getAs(MimeType.PDF).setName('Buat-Duit-Guna-AI.pdf');
  const support = PROPS.getProperty('SUPPORT_EMAIL') || Session.getEffectiveUser().getEmail();
  const first = String(name || '').split(' ')[0] || 'tuan/puan';
  const html =
    '<p>Assalamualaikum dan salam sejahtera ' + escapeHtml_(first) + ',</p>' +
    '<p>Terima kasih kerana membeli <strong>Buat Duit Guna AI</strong>. Ebook anda dilampirkan dalam emel ini (PDF, 50 muka surat).</p>' +
    '<p>Cadangan: mulakan dengan Bab 1 dan 2, kemudian ikut Pelan Tindakan 30 Hari dalam Bab 9.</p>' +
    '<p>Ada masalah membuka fail? Balas emel ini atau hubungi ' + escapeHtml_(support) + '.</p>' +
    '<p>Semoga berjaya!<br>Jelajah Minda</p>';
  MailApp.sendEmail({
    to: email,
    subject: 'Ebook anda: Buat Duit Guna AI',
    htmlBody: html,
    name: 'Jelajah Minda',
    replyTo: support,
    attachments: [pdf]
  });
}

// ---------- Fungsi manual (jalankan dari editor Apps Script) ----------

/** Semak semua tetapan wujud dan sambungan ke Billplz berfungsi. */
function ujiTetapan() {
  ['BILLPLZ_API_KEY', 'BILLPLZ_COLLECTION_ID', 'BILLPLZ_XSIGNATURE', 'PRICE_CENTS',
   'WEBAPP_URL', 'REDIRECT_URL', 'PDF_FILE_ID', 'SHEET_ID'].forEach(cfg_);
  DriveApp.getFileById(cfg_('PDF_FILE_ID')).getName();
  sheet_();
  const res = UrlFetchApp.fetch(apiBase_() + '/collections/' + cfg_('BILLPLZ_COLLECTION_ID'),
    { headers: { Authorization: authHeader_() }, muteHttpExceptions: true });
  console.log('Mod:', isSandbox_() ? 'SANDBOX' : 'LIVE', '| Collection HTTP', res.getResponseCode());
  if (res.getResponseCode() !== 200) throw new Error('Kunci API atau Collection ID salah: ' + res.getContentText());
  console.log('Semua tetapan OK.');
}

/** Hantar semula ebook untuk satu bil yang sudah dibayar. Tukar BILL_ID sebelum jalankan. */
function hantarSemula() {
  const BILL_ID = 'TUKAR_KEPADA_BILL_ID';
  const bill = getBill_(BILL_ID);
  if (!bill || !bill.paid) throw new Error('Bil tidak dijumpai atau belum dibayar.');
  sendEbook_(bill.email, bill.name);
  console.log('Ebook dihantar semula kepada', bill.email);
}

// ---------- Pembantu ----------

function getBill_(id) {
  const res = UrlFetchApp.fetch(apiBase_() + '/bills/' + encodeURIComponent(id),
    { headers: { Authorization: authHeader_() }, muteHttpExceptions: true });
  return res.getResponseCode() === 200 ? safeJson_(res.getContentText()) : null;
}

function sheet_() {
  const ss = SpreadsheetApp.openById(cfg_('SHEET_ID'));
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(SHEET_NAME);
    sh.appendRow(HEADERS);
    sh.setFrozenRows(1);
  }
  return sh;
}

function findRow_(sh, billId) {
  const last = sh.getLastRow();
  if (last < 2) return 0;
  const ids = sh.getRange(2, COL.bill, last - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(billId)) return i + 2;
  return 0;
}

function normaliseMobile_(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('0')) d = '6' + d;
  if (!d.startsWith('60')) d = '60' + d;
  return /^60\d{8,10}$/.test(d) ? '+' + d : '';
}

function isSandbox_() { return String(PROPS.getProperty('BILLPLZ_SANDBOX')).toLowerCase() === 'true'; }
function apiBase_() { return isSandbox_() ? 'https://www.billplz-sandbox.com/api/v3' : 'https://www.billplz.com/api/v3'; }
function authHeader_() { return 'Basic ' + Utilities.base64Encode(cfg_('BILLPLZ_API_KEY') + ':'); }

function cfg_(k) {
  const v = PROPS.getProperty(k);
  if (!v) throw new Error('Tetapan Script Properties hilang: ' + k);
  return v;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function safeJson_(s) { try { return JSON.parse(s); } catch (e) { return null; } }
function escapeHtml_(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function text_(s) { return ContentService.createTextOutput(s); }
