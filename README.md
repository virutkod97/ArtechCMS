# ArtechCMS

Phần mềm web quản lý **nhiều máy ghi âm Artech** (dòng AJ/AK/AQ, giao thức TCP 6066) — tự động tải file ghi âm về máy, nghe lại ngay trên web, không cần phần mềm PhoneRec gốc.

## Tính năng
- Quản lý **nhiều thiết bị Artech** cùng lúc (thêm/sửa/xóa, test kết nối).
- **Tự động tải** file ghi âm theo chu kỳ (mặc định 15 phút, cấu hình từng thiết bị).
- Hai phương thức tải: **FTP (khuyến nghị, ổn định)** hoặc giao thức 6066.
- **Không tải lại** file đã có (dedup theo đường dẫn FTP / CDR index, lưu trong SQLite).
- Mật khẩu nhập ẩn, mã hóa khi lưu (DPAPI trên Windows).
- **Nghe ngay trên web** — tự giải mã IMA ADPCM → PCM (không cần ffmpeg).
- **Duyệt + tải thủ công** mọi file đã lưu.
- **Cập nhật online** từ GitHub (nút ⟳ Update) hoặc `update.bat`.
- **1-click deploy** trên Windows.

## Chạy nền tự động cùng Windows (khuyến nghị)

Cho ArtechCMS chạy nền và tự bật khi mở máy, không cần mở cửa sổ hay đăng nhập:

1. Cài **Python 3.9+** (tick *Add to PATH*).
2. Lấy source (`git clone https://github.com/virutkod97/ArtechCMS`), vào thư mục.
   Nên đặt ngoài `C:\Program Files` (ví dụ `C:\ArtechCMS`) để tự cập nhật không vướng quyền.
3. Chuột phải **`install-service.bat`** -> **Run as administrator**.
4. Mở trình duyệt: **https://localhost:8787** (đợi vài giây lần đầu).

Chạy nền qua **Task Scheduler** (tác vụ tên **ArtechCMS**, tài khoản SYSTEM, chạy
lúc khởi động). Không dùng pywin32-service vì kém ổn định với Python mới. Tự chạy
lại sau khi bấm Cập nhật. Gỡ: **`uninstall-service.bat`** (quyền Administrator) —
dữ liệu `data\` và `recordings\` vẫn giữ.

> Muốn chạy dạng cửa sổ (xem log trực tiếp)? Dùng `deploy_windows.bat`.

## Cài đặt nhanh (Windows)
1. Cài **Python 3.9+** (nhớ tick *Add to PATH*) và **Git** (để update online).
2. Lấy source:
   ```
   git clone https://github.com/virutkod97/ArtechCMS
   cd ArtechCMS
   ```
3. Chạy **`deploy_windows.bat`** (double-click). Nó tự tạo venv, cài thư viện, khởi động.
4. Mở trình duyệt: **https://localhost:8787**

> Cổng web mặc định `8787`. Đổi bằng biến môi trường `ARTECHCMS_PORT`.

## Thêm thiết bị
Tab **Thiết bị** → **+ Thêm thiết bị**:
- **IP thiết bị**: IP máy ghi âm Artech (vd `10.43.12.240`)
- **User/Password**: mặc định `admin` / `1111`
- **Client IP / MAC**: IP + MAC của máy chạy app (giúp khớp định dạng gói login; để trống vẫn thường chạy)
- **Chu kỳ tải**: số phút giữa 2 lần tải tự động
- **Số ngày lùi**: tải file của N ngày gần nhất mỗi lần quét

Bấm **Lưu** → **Test kết nối** để kiểm tra, hoặc **⬇ Tải ngay**.

## Cấu trúc
```
app.py                Flask app + scheduler + API
artech/protocol.py    Giao thức 6066: login, pull, giải mã IMA ADPCM, carve WAV
artech/downloader.py  Job tải + dedup theo index
artech/db.py          SQLite: devices / recordings / settings
templates/ static/    Giao diện web
recordings/dev<N>/     File .wav theo từng thiết bị
data/artechcms.db     Cơ sở dữ liệu
```

## Giao thức Artech (6066) — tóm tắt kỹ thuật
- **Login**: `40 01 01 00` + struct 320 byte, chuỗi UTF‑16LE: user@0x04, pass@0x24, version@0x44, clientIP@0x64, MAC@0x84, deviceIP@0xC0. Reply bắt đầu `62 00 01 02`.
- **Chọn ngày**: `04 00 0C 13 00 00` rồi `42 00 0C 11` + SYSTEMTIME(ngày).
- **Kéo dữ liệu**: client gửi `06 00 0C 07 00 10 00 00` lặp lại; thiết bị đẩy từng chunk 4096 byte, mỗi chunk có marker `06 10 0C 07 00 10 00 00` ở đầu.
- **Khung file**: `<delim 0D0009363A00002D3A0000> <u32 CDR_index> 06 00 0C 0A <u32 size> 00 00 <payload>`. Payload là WAV IMA ADPCM (mono 8000 Hz) đã bị chèn marker — lọc marker để ra WAV sạch.

## Cách hoạt động (standalone, không cần phần mềm gốc)

Thiết bị lưu danh sách cuộc gọi trong SQLite theo ngày
(`\Hard Disk\Sqlite\<YYYY>\<YYYYMM>\CDR<YYYYMMDD>.db`, bảng `CdrTable` có cột
`RecFilePath` + metadata). ArtechCMS:

1. Đăng nhập thiết bị qua cổng **6066** (user/pass, mặc định `admin`/`1111`).
2. Tự tải file CDR DB của thiết bị cho N ngày gần nhất (theo "Số ngày lùi").
3. Đọc `CdrTable`, rồi tải từng WAV qua `0c/06` dựng byte-exact từ bản ghi CDR
   (đã kiểm chứng 10/10 với capture thật).

Chỉ tải file hoàn tất (`.wav`, FileSize>0), bỏ qua `.tmp`, dedup theo `RecFilePath`.
Không cần phần mềm gốc. Lưu ý: thiết bị cho ít phiên đồng thời — **tắt phần mềm
gốc** khi ArtechCMS kết nối.

## Cập nhật online
Nút **⟳ Update**: nếu thư mục là git clone và có cài git → `git pull`; nếu chạy từ
file zip → tự tải `main.zip` từ GitHub và ghi đè code (giữ nguyên `data/`,
`recordings/`). Sau đó app thoát với mã 3 để `deploy_windows.bat` khởi động lại.

## License
Nội bộ EVNNPC. Dùng cho thiết bị do bạn sở hữu/quản trị.

## Đăng nhập & phân quyền

Lần đầu mở sẽ có sẵn tài khoản quản trị **admin / admin** — đăng nhập xong hãy đổi
mật khẩu ngay (tab **Hệ thống** → Đổi mật khẩu). Tab **Hệ thống** (chỉ quản trị)
dùng để: cập nhật phần mềm, tạo người dùng, phân quyền theo từng thiết bị và quyền
thêm/sửa/xóa thiết bị.

## HTTPS

ArtechCMS chạy **HTTPS** mặc định trên cùng cổng (`https://<máy-chủ>:8787`).

- Lần chạy đầu tự tạo một CA nội bộ (`data/ssl/ca.crt`) và chứng chỉ máy chủ ký bởi CA đó
  (gồm tên máy, FQDN, localhost và các IP của máy). Chứng chỉ máy chủ tự cấp lại khi sắp hết hạn
  hoặc khi đổi tên máy/IP — CA giữ nguyên nên không phải cài lại.
- Để trình duyệt hết cảnh báo: tải CA ở tab **Hệ thống → Tải chứng chỉ CA** (hoặc `https://<máy-chủ>:8787/ca.crt`)
  rồi cài vào *Trusted Root Certification Authorities* (hoặc đẩy bằng GPO cho cả domain).
- Dùng chứng chỉ riêng (ví dụ cấp từ AD CS): chép vào `data/ssl/server.crt` + `data/ssl/server.key`
  (PEM) và tạo file rỗng `data/ssl/custom`, rồi khởi động lại dịch vụ.
- Tắt HTTPS: đặt biến môi trường `ARTECHCMS_HTTPS=0`.
