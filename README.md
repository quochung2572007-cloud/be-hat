# Bè Hát

Ứng dụng tạo bè từ bản thu do bạn cung cấp. Chế độ cá nhân lắng nghe trên 127.0.0.1. Để chạy cho nhiều người qua HTTPS, xem [hướng dẫn triển khai](DEPLOY.md). Giao diện chạy trên Edge hoặc Chrome.

## Chạy trong trình duyệt

Bản tĩnh xử lý bản thu trên thiết bị, tối đa 5 phút. Chế độ Tách nhanh mặc định dùng [Spleeter 2 stems](https://github.com/deezer/spleeter) với [hai mô hình ONNX FP16](https://huggingface.co/csukuangfj/sherpa-onnx-spleeter-2stems-fp16) cho giọng hát và nhạc đệm. Chế độ Tách chi tiết dùng MDX-Net Voc FT cho bản phối khó tách. Trình duyệt tải mô hình khi cần, ưu tiên WebGPU và chuyển sang WebAssembly trên CPU nếu cần. Dự án nằm trong bộ nhớ của tab, nên tải lại trang sẽ đóng dự án. Có thể nghe và chỉnh từng track ngay trên web.

Dùng `python build_browser.py dist` để tạo thư mục tĩnh. Phục vụ thư mục đó qua HTTPS hoặc localhost với MIME `text/javascript` cho MJS và `application/wasm` cho WASM. Chỉ cần máy chủ tệp tĩnh.

## Chạy trên Windows

1. Giải nén toàn bộ thư mục. Cài Python 3.13 64-bit và thêm Python vào PATH nếu máy chưa có.
2. Nhấp đúp **start.cmd**. Lần đầu, chương trình tạo môi trường riêng và tải thư viện Python nếu cần. Trong workspace gốc, chương trình dùng môi trường đã cài trong `work/venv`.
3. Mở [phòng thu](http://127.0.0.1:8769/) nếu trình duyệt chưa tự mở. Khi chạy thủ công, giữ cửa sổ máy chủ trong khi dùng. Nhấn Ctrl+C để dừng.

Để Bè Hát tự chạy khi đăng nhập Windows, mở PowerShell trong thư mục đã cài và chạy `.\autostart.ps1` một lần. Tác vụ BeHat chạy nền cho tài khoản hiện tại. Nếu chuyển thư mục, chạy lại lệnh ở vị trí mới. Dùng `.\autostart.ps1 -Disable` để bỏ tự khởi động.

Có thể chạy thủ công từ PowerShell trong thư mục chứa app.py.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe setup_model.py
.\.venv\Scripts\python.exe launch.py
```

Gói ZIP đã có mô hình UVR-MDX-NET-Voc_FT. Với mã nguồn GitHub, start.cmd và Docker tự chạy setup_model.py để tải khoảng 64 MiB từ [kho mô hình UVR](https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Voc_FT.onnx) và kiểm tra SHA-256. PyAV cung cấp bộ giải mã và bộ mã hóa MP3.

Cấu hình trong config.example.cmd cho phép chọn cổng BEHAT_PORT, thời gian hết hạn BEHAT_TTL_SECONDS (mặc định 3600, tối thiểu 60) và tự mở trình duyệt BEHAT_OPEN_BROWSER (1 hoặc 0). Đổi cổng nếu 8769 đang được sử dụng.

## Tạo bè

- Chọn, kéo hoặc dán tệp từ clipboard nếu trình duyệt hỗ trợ. Dùng WAV, MP3, M4A, FLAC, OGG, MP4, MOV hoặc WebM. Video tối đa 2 GiB, audio tối đa 512 MiB. Thời lượng âm thanh từ 0,5 giây đến 5 phút. Với video tương thích, Mediabunny 1.66.8 đọc luồng âm thanh đầu tiên ngay trong trình duyệt, chuyển nguyên gói âm thanh vào tệp riêng rồi gửi tới máy chủ cục bộ. Nếu định dạng không hỗ trợ, ứng dụng gửi cả video để PyAV đọc. Thư viện nằm trong gói, kèm giấy phép MPL 2.0.
- Kéo trên sóng âm hoặc nhập thời gian để cắt đoạn. Mỗi tệp mới mặc định bật tách giọng và tự nhận diện giọng. Với bản thu một giọng sạch, có thể tắt tách giọng. Đổi tệp giữ các quãng bè đã chọn và bỏ chỉnh sửa theo thời gian của bản cũ.
- Chọn tối đa sáu bè. Hai danh sách nốt cho mỗi bè đặt giới hạn dưới và trên. Chế độ thang âm dùng bậc gần nhất trong giọng trưởng hoặc thứ tự nhiên. Chế độ cố định dùng số bán âm đã chọn. Nếu nốt vượt âm vực, chương trình thử đổi octave và đánh dấu trên sóng âm. Nếu vẫn vượt, nốt đó được tắt.
- **Nghe gốc** phát đoạn đang chọn trước khi tách. **Nghe thử 10s** xử lý tối đa 10 giây từ đầu đoạn. **Tạo bè** xử lý cả đoạn. Nếu bật tách giọng và đoạn dài hơn 25 giây, bản nghe thử xuất hiện trước khi bản đầy đủ sẵn sàng. Ứng dụng lưu từng khối giọng đã tách trong dự án, dùng lại các khối giao nhau và phần phân tích cao độ của đoạn vừa tạo khi bạn đổi bè. Giọng tự động được ước lượng lại theo độ dài đoạn. Để giữ cùng giọng giữa preview và bản đầy đủ, hãy chọn thủ công.
- **Chỉ nghe bè** tắt giọng chính và nền. **Nghe cả bản phối** bật lại tất cả track. **Lặp 10s** chọn và lặp 10 giây từ vị trí đang nghe, hoặc 10 giây cuối nếu gần hết. Với đoạn ngắn hơn 10 giây, nút lặp cả đoạn.
- Nếu đoạn thử thiếu giọng hát, dùng **Thử 10 giây tiếp theo** để chuyển tới đoạn kế tiếp. Khi tất cả các track đang bật đều im lặng, ứng dụng nhắc kiểm tra âm lượng trước khi xuất bản mix.
- Bấm trên sóng âm của track để tua. Kéo chọn đoạn để lặp hoặc chỉnh nốt. Các mốc chỉnh sửa tính từ đầu tệp gốc. Chọn giọng cho đoạn hoặc offset nguyên từ −12 đến +12 bán âm. Thêm chỉnh sửa rồi tạo lại. Chỉnh sửa sau cùng được ưu tiên khi các vùng chồng nhau.
- Tắt, solo, chỉnh âm lượng và pan từng track. Khi solo nhiều track, các track solo đang bật cùng phát. Ở tốc độ 1×, Web Audio dùng chung một đồng hồ cho tất cả track, cho phép chỉnh âm lượng khi đang phát. Các tốc độ khác dùng bản phối WAV với tính năng giữ cao độ của trình duyệt.
- Nút tải ở từng track xuất WAV. ZIP chứa tất cả stem. Mix WAV và MP3 dùng trạng thái mixer hiện tại, có giảm gain chung khi đỉnh vượt 29000/32767. WAV PCM 16 bit, 44,1 kHz. Vocal và nền stereo, bè mono, mix stereo. Các stem bắt đầu tại mẫu đầu của đoạn đã chọn và có cùng số mẫu. MP3 256 kbps có thể có độ trễ mã hóa tùy trình phát.

## Xử lý và giới hạn

Praat qua thư viện Parselmouth đo cao độ theo bước 10 ms và chọn đường cao độ liên tục qua nhiều khung. Phân bố lớp cao độ được so với 24 mẫu giọng. Độ tin cậy là chỉ số dựa trên chênh lệch điểm và lượng dữ liệu hữu thanh. Đây là ước lượng, chưa hiệu chuẩn theo xác suất. Bè diatonic dùng chênh lệch giữa các bậc thang âm và giữ độ lệch của giọng gốc. TD-PSOLA ghép lại chu kỳ giọng thật để giữ thời gian và hạn chế thay đổi formant. Với quãng cao từ 10 bán âm, ứng dụng lọc lệch DC và cân bằng âm lượng theo từng cụm nốt. Với quãng thấp từ 10 bán âm, ứng dụng dùng YIN và bộ ghép xung riêng. Đoạn ít tin cậy được giảm âm, một phần phụ âm gần nốt hát được giữ ở mức thấp.

Phân tích dựa vào giai điệu đơn âm. Các hợp âm, đoạn có nhiều giọng, chuyển giọng, vibrato mạnh hoặc nhạc nền còn sót có thể làm sai cao độ. Chuyển quãng lớn có thể tạo tiếng rung hoặc làm thay đổi âm sắc. Với bản có nhạc nền, mô hình MDX-Net dự đoán vocal, sau đó lấy phần dư làm nền. Vocal bị lọt vào nền sẽ ảnh hưởng khi solo. Tốc độ phụ thuộc CPU, độ dài và số bè.

Khuyến nghị CPU 4 nhân, RAM 8 GB, 3 GB trống cho một dự án dài. Máy có ít RAM nên thử đoạn ngắn. Windows 64-bit dùng ONNX Runtime DirectML khi có GPU tương thích, tự chuyển về CPU khi gặp lỗi. Đặt BEHAT_CPU=1 để buộc dùng CPU. Khâu đo và tạo bè chạy trên CPU. Trình duyệt giữ các stem và mix trong RAM.

Chế độ cá nhân chạy một tác vụ tạo bè tại một thời điểm, tối đa 4 tác vụ đang xử lý hoặc chờ. Hủy được kiểm tra giữa các khối, nên có thể phải đợi lượt suy luận mô hình hiện tại. Nút Xóa dự án xóa nguồn và các bản render. Dữ liệu quá hạn được quét mỗi phút khi máy chủ chạy, kể cả sau khi khởi động lại. Thư mục tạm là `%TEMP%\BeHat-local`. Máy chủ không lưu nhật ký truy cập. Tải lại trang trong cùng tab khôi phục dự án khi máy chủ còn giữ kết quả.

## Kiểm tra lại

Chạy `python check.py` trong môi trường đã cài thư viện. Bài kiểm tra tự sinh 7 nốt và một giây im lặng, đo phổ tần, kiểm tra sáu quãng, thời lượng, vị trí bắt đầu, đổi octave và dịch cố định. Kết quả mong đợi kết thúc bằng OK.

Đã thử trên Windows và Edge với WAV và MP4 tự tạo. Kiểm tra trực tiếp trình phát, tải stem, ZIP, WAV, MP3, mute, solo, offset từng đoạn, hủy, xóa và lỗi vượt giới hạn. Mô hình tách giọng đã chạy CPU trên tín hiệu tổng hợp. Các phép đo này chưa đánh giá độ tự nhiên của bản hát thật.

Đã kiểm tra video MP4 257.629.397 byte dài 230 giây trên Intel Core i5-10300H và GTX 1650. Hai lượt chạy cho thời gian mở tệp 3,6–4,6 giây, có bản nghe thử sau 9–13 giây và hoàn tất một bè sau 70–74 giây tính từ lúc chọn tệp. Lần tạo lại với thêm một bè dùng lại phần phân tích và mất khoảng 29 giây. Tín hiệu thử tổng hợp dùng để đo tốc độ, thời gian thực tế tùy máy và tệp.

Đợt kiểm tra trước triển khai dùng Edge ở các độ rộng 320, 360, 390, 768 và 1024 px. Đã thử giữ vị trí phát và vùng lặp sau khi tải lại, xử lý tệp lỗi, bản thu im lặng, xuất WAV sau khi bật lại âm thanh, và hủy một tác vụ khi phiên khác đang xử lý. Đã thử trên Docker Desktop với HTTPS nội bộ. Chưa kiểm tra trên Safari hoặc thiết bị iOS thật.
