# Sổ Tay – Ghi chú, Nhắc hẹn, Note nhanh (PWA) · v1.1

## Tính năng chính
- **Note nhanh**: gõ hoặc **nói** (micro, tiếng Việt) là tự lưu; 1 chạm chuyển thành Ghi chú / Nhắc hẹn.
- **Ghi chú**: checklist, màu thẻ, tag, ghim, **ảnh đính kèm tự nén** (camera hoặc thư viện), **mẫu ghi chú**, **riêng tư (khoá PIN)**.
- **Nhắc hẹn**: ưu tiên, lặp lại, báo thức + thông báo, hoãn, **xem lịch tháng**, **Pomodoro 15/25/45 phút**.
- **Vuốt thẻ**: phải = Hoàn thành / Ghim / Thành ghi chú · trái = Lưu trữ / Xoá.
- **Chia sẻ** sang Zalo, Messenger, Gmail… · **Xuất ảnh PNG** và **Markdown (.md)**.
- **Cài đặt**: hồ sơ (đổi tên, ảnh riêng hoặc 1 trong 10 ảnh mẫu), khoá PIN (băm SHA-256), sáng/tối, 8 màu chủ đạo, 6 font, 4 cỡ chữ, mật độ, 24h/12h, ngày đầu tuần, 3 kiểu chuông + âm lượng, rung, hoãn mặc định, **Không làm phiền**, tự dọn thùng rác 7/15/30 ngày, nhắc sao lưu, dung lượng, đặt lại app (2 bước).
- **Đồng bộ đám mây miễn phí**: GitHub Gist hoặc Google Sheets (Apps Script), gộp theo `updatedAt`, có ghi nhận mục đã xoá.

## Các file
| File | Vai trò |
|---|---|
| `index.html` | Khung giao diện, bộ icon SVG |
| `style.css` | Giao diện mobile-first, sáng/tối, vùng tai thỏ |
| `app.js` | Toàn bộ xử lý: IndexedDB, Note nhanh, Ghi chú, Nhắc hẹn, báo thức, sao lưu |
| `manifest.json` | Thông tin để cài app (tên, icon, toàn màn hình, dọc) |
| `sw.js` | Service Worker: cache để chạy offline, xử lý nút trên thông báo |
| `icons/` | Icon app 192/512, maskable, iPhone, badge thông báo |

## 1. Chạy thử trên máy tính
Service Worker và cài app **chỉ chạy qua http(s)**, không chạy khi bấm đúp mở file trực tiếp.

```bash
cd sotay-pwa
python -m http.server 8080      # hoặc: npx serve .
```
Mở `http://localhost:8080` bằng Chrome. Bấm F12 → biểu tượng điện thoại để xem giao diện mobile.

## 2. Đưa lên mạng để mở trên điện thoại (miễn phí, có https)
Chọn một cách:
- **Netlify Drop**: vào app.netlify.com/drop → kéo thả cả thư mục `sotay-pwa` → nhận link `https://...netlify.app`.
- **GitHub Pages**: tạo repo, tải các file lên → Settings → Pages → Branch `main` → nhận link `https://<tên>.github.io/<repo>/`.
- **Vercel / Cloudflare Pages**: tương tự, kéo thả thư mục.

## 3. Cài lên màn hình chính
- **Android (Chrome)**: mở link → menu ⋮ → **Cài đặt ứng dụng** (hoặc vào tab *Tiện ích* trong app → nút **Cài đặt "Sổ Tay"**).
- **iPhone (Safari)**: mở link → nút Chia sẻ → **Thêm vào MH chính**. Thông báo chỉ hoạt động khi đã thêm vào MH chính và iOS 16.4 trở lên.
- Sau khi cài: mở app một lần khi có mạng, từ đó chạy offline hoàn toàn.
- Vào *Tiện ích* → **Bật thông báo** → **Gửi thông báo thử**.

## 4. Đóng gói thành file APK bằng GitHub (không cần cài gì trên máy)
Thư mục đã có sẵn: `package.json`, `capacitor.config.json`, `.github/workflows/build-apk.yml` (quy trình build tự động), `assets/` (icon Android), `android-sign/debug.keystore` (khoá ký cố định để bản mới cài đè bản cũ).

**Bước 1 – Tạo repo:** github.com → nút **New** → đặt tên `sotay` → chọn *Public* hoặc *Private* → **Create repository**.

**Bước 2 – Tải code lên:** trong repo bấm **Add file → Upload files** → kéo thả TẤT CẢ file và thư mục bên trong `sotay-pwa` (không kéo chính thư mục `sotay-pwa`) → **Commit changes**.
> Thư mục `.github` là thư mục ẩn, có thể không được kéo theo. Kiểm tra: nếu repo chưa có `.github/workflows/build-apk.yml` thì bấm **Add file → Create new file**, gõ tên `.github/workflows/build-apk.yml`, dán nội dung file đó vào → **Commit**.

**Bước 3 – Chờ build:** mở tab **Actions** → thấy quy trình **Build APK** đang chạy (khoảng 5–8 phút). Dấu ✓ xanh là xong. Dấu ✗ đỏ: bấm vào để xem bước lỗi.

**Bước 4 – Tải APK:** trang chính repo → mục **Releases** (cột bên phải) → bản mới nhất → tải file `SoTay-v1.1.x.apk`. Gửi file qua Zalo/Drive sang điện thoại hoặc mở link Release ngay trên điện thoại.

**Bước 5 – Cài:** mở file APK → cho phép *Cài ứng dụng không rõ nguồn gốc* → Cài đặt. Lần đầu mở app, bấm **Cho phép** thông báo. Nếu Android 12+ hỏi "Báo thức & lời nhắc", hãy bật để báo đúng giờ.

**Cập nhật về sau:** sửa file trên GitHub (bấm biểu tượng bút chì) hoặc tải đè file mới → GitHub tự build lại → Release mới có APK mới, cài đè lên bản cũ, dữ liệu vẫn giữ.

**Bản APK khác bản web:**
- Nhắc hẹn dùng **thông báo của Android**, báo đúng giờ kể cả khi đã tắt app (có nút Hoàn thành / Hoãn ngay trên thông báo).
- Xuất file / chia sẻ ảnh dùng menu chia sẻ của Android.
- Nhập bằng giọng nói trong APK chưa hỗ trợ (WebView Android không có nhận dạng giọng nói) – dùng nút micro trên bàn phím Gboard thay thế.
- Khoá ký `android-sign/debug.keystore` dùng cho cài trực tiếp. Muốn đưa lên Google Play cần tạo khoá riêng và build bản `release`.

**Cách khác:** PWABuilder – đưa web lên link https (GitHub Pages: Settings → Pages → Branch `main` → Save), vào pwabuilder.com dán link → Android → tải gói APK.

## 5. Đồng bộ đám mây
**GitHub Gist** (dễ nhất): github.com → Settings → Developer settings → Personal access tokens → Tokens (classic) → Generate new token → chỉ tích quyền `gist`. Trong app: Cài đặt → Đồng bộ đám mây → GitHub Gist → dán token → bấm **Đẩy lên** (app tự tạo Gist riêng tư và điền Gist ID). Trên máy thứ 2 nhập cùng token + Gist ID → **Tải về**.

**Google Sheets**: Cài đặt → Đồng bộ đám mây → Google Sheets → mở “Hướng dẫn & mã Apps Script” → **Sao chép mã** và làm theo 4 bước hiện trong app. Nhập URL `/exec` và mã bí mật (KEY) vào app.

Bật **Tự động đồng bộ** để app tự gộp khi mở, khi có mạng trở lại và 20 giây sau mỗi lần sửa. Token và mã bí mật chỉ nằm trên máy, không có trong file sao lưu.

## 6. Giới hạn cần biết
- Nhập bằng giọng nói dùng dịch vụ nhận dạng của trình duyệt (Chrome Android, Safari iOS 14.5+), cần mạng.
- Ảnh được nén còn khoảng 100–250 KB/ảnh; tối đa 10 ảnh mỗi ghi chú. Ảnh làm file đồng bộ nặng hơn.
- Quên mã PIN: không khôi phục được (chỉ lưu dạng băm); phải đặt lại app, nên bật đồng bộ hoặc sao lưu.
- Bản web/PWA: chuông và thông báo chạy khi app đang mở hoặc vừa chạy nền. Nếu app bị hệ điều hành đóng hẳn, trình duyệt không tự đánh thức được để báo đúng giờ (web chưa có API hẹn giờ thông báo offline). Khi mở lại, các việc đã đến giờ được báo ngay và tô đỏ trong mục **Quá hạn**. Lịch quan trọng → dùng Cách B.
- Dữ liệu nằm riêng trên từng máy/trình duyệt. Dùng **Xuất file .json** để sao lưu hoặc chuyển máy.
- Khi sửa code: tăng `VERSION` trong `sw.js` (ví dụ `v1.0.1`) để điện thoại nhận bản mới.

## 7. Mẹo dùng
- Ô tìm kiếm: gõ từ khoá, hoặc `#Công việc` để lọc theo tag.
- Trong checklist: Enter để xuống mục mới; Ctrl+Enter để lưu nhanh trên máy tính.
- Vuốt thanh nắm của bảng soạn xuống, chạm nền mờ, hoặc nút Back để đóng (ghi chú tự lưu).
- Thùng rác tự xoá hẳn sau 30 ngày.
