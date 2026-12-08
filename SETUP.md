# Panduan Setup: Billplz + Google Apps Script

Aliran pembayaran:

```
Landing page  →  Apps Script (cipta bil)  →  Halaman bayaran Billplz
                                                   │
           terima-kasih.html  ←  redirect  ────────┤
                                                   │
Apps Script (callback) ← sahkan X-Signature ───────┘
   → semak bil dengan API Billplz → catat dalam Google Sheet → emel PDF kepada pembeli
```

Kunci API Billplz disimpan **hanya** dalam Script Properties Apps Script. Ia tidak pernah berada dalam landing page atau repo ini. Harga juga ditetapkan di pelayan (`PRICE_CENTS`), jadi pembeli tidak boleh mengubahnya.

---

## 1. Billplz

Mula dengan **sandbox** dahulu (https://www.billplz-sandbox.com) untuk ujian tanpa duit sebenar.

1. Log masuk Billplz → **Billing** → **Create Collection**. Namakan, contohnya "Ebook Buat Duit Guna AI". Salin **Collection ID** (contoh `abc_12de`).
2. **Settings** → salin **API Secret Key**.
3. **Settings** → aktifkan **X Signature Key** → salin kuncinya.

## 2. Google Drive dan Google Sheet

1. Muat naik `Buat-Duit-Guna-AI.pdf` ke Google Drive. **Jangan kongsi fail ini secara awam.** Buka fail, kemudian salin ID dari URL: `https://drive.google.com/file/d/`**`FILE_ID`**`/view`.
2. Cipta Google Sheet kosong, contohnya "Pesanan Ebook". Salin ID dari URL: `https://docs.google.com/spreadsheets/d/`**`SHEET_ID`**`/edit`. Tab `Pesanan` akan dicipta secara automatik.

## 3. Google Apps Script

1. Pergi ke https://script.google.com → **New project**. Namakan "Checkout Ebook".
2. Padam kod contoh dan tampal isi `apps-script/Code.gs`.
3. **Project Settings** (ikon gear) → tandakan **Show "appsscript.json" manifest file in editor**. Buka `appsscript.json` dan gantikan dengan isi `apps-script/appsscript.json`.
4. **Deploy** → **New deployment** → jenis **Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone**
   - Klik **Deploy** dan benarkan (authorize) akses.
   - Salin **Web app URL** (berakhir dengan `/exec`).

## 4. Script Properties

**Project Settings** → **Script Properties** → **Add script property**:

| Property | Nilai |
|---|---|
| `BILLPLZ_API_KEY` | API Secret Key dari langkah 1 |
| `BILLPLZ_COLLECTION_ID` | Collection ID |
| `BILLPLZ_XSIGNATURE` | X Signature Key |
| `BILLPLZ_SANDBOX` | `true` semasa ujian, `false` untuk live |
| `PRICE_CENTS` | `1790` (RM17.90 dalam sen) |
| `WEBAPP_URL` | URL `/exec` dari langkah 3 (untuk callback) |
| `REDIRECT_URL` | `https://DOMAIN-ANDA/terima-kasih.html` |
| `PDF_FILE_ID` | ID fail PDF di Drive |
| `SHEET_ID` | ID Google Sheet |
| `SUPPORT_EMAIL` | `officialjelajahminda@gmail.com` |

Kemudian pilih fungsi **`ujiTetapan`** dalam editor → **Run**. Log mesti tunjuk `Semua tetapan OK.`

## 5. Landing page

Dalam `config.js`, isi URL Web App:

```js
window.CHECKOUT_URL = "https://script.google.com/macros/s/XXXX/exec";
```

Kemudian deploy laman ini (contohnya Render Static Site: publish directory `.`, tiada build command).

## 6. Ujian

1. Dengan `BILLPLZ_SANDBOX=true`, buka landing page, isi borang dan bayar menggunakan bank ujian sandbox.
2. Semak:
   - Halaman `terima-kasih.html` tunjuk "Pembayaran berjaya".
   - Baris baharu dalam Sheet dengan status `paid` dan tarikh dalam lajur "Ebook dihantar".
   - Emel dengan lampiran PDF diterima.
3. Untuk live: tukar `BILLPLZ_API_KEY`, `BILLPLZ_COLLECTION_ID` dan `BILLPLZ_XSIGNATURE` kepada kunci akaun **live**, dan set `BILLPLZ_SANDBOX=false`.

## Nota penting

- **Setiap kali ubah Code.gs**, pergi ke **Deploy → Manage deployments → Edit (ikon pensel) → Version: New version → Deploy**. Cara ini mengekalkan URL `/exec` yang sama. Jangan cipta deployment baharu, kerana URL akan berubah.
- Had emel Apps Script untuk akaun Gmail biasa ialah lebih kurang **100 emel sehari**. Google Workspace membenarkan lebih banyak.
- Pembeli tidak terima emel? Jalankan fungsi `hantarSemula` dengan Bill ID dari Sheet.
- Callback hanya menghantar ebook sekali bagi setiap bil (disemak melalui lajur "Ebook dihantar").
