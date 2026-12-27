# Đưa Bè Hát lên Internet

Gói này chạy trên một máy chủ Linux có Docker Engine và Docker Compose v2. Caddy nhận HTTPS và chuyển tiếp đến ứng dụng Python trong mạng riêng. Chế độ chạy trực tiếp bằng start.cmd chỉ dành cho máy cá nhân.

## Chuẩn bị

- Dùng máy chủ có sẵn, tối thiểu 4 vCPU, 8 GB RAM và khoảng 40 GB trống để chạy cấu hình mẫu. Nếu có ít RAM hơn, đặt BEHAT_WORKERS=1. Cấu hình mẫu chạy CPU, không cần dịch vụ AI trả phí.
- Trỏ bản ghi DNS của tên miền bạn kiểm soát về máy chủ. Cho phép TCP 80 và 443. Caddy tự cấp chứng chỉ TLS khi tên miền truy cập được. Cổng 8000 chỉ dùng trong Docker.
- Giải nén toàn bộ gói, kể cả .env.example, .dockerignore và mô hình vocals.onnx. Không đưa thư mục dữ liệu hoặc tệp bí mật vào bộ mã nguồn.

## Bắt đầu

Trong thư mục BeHat trên máy chủ, tạo tệp .env từ .env.example. Thay studio.example.com bằng tên miền thật, không kèm https:// hay đường dẫn.

```sh
cp .env.example .env
nano .env
docker compose config --quiet
docker compose up -d --build
docker compose ps
```

Khi dịch vụ studio báo healthy, mở tên miền HTTPS trong trình duyệt. Thử chọn tệp, tạo bè, phát và tải WAV. Kiểm tra thêm trong cửa sổ riêng tư để xác nhận dự án độc lập. Xem trạng thái với `docker compose logs --tail 50`. Dừng dịch vụ bằng `docker compose down`. Dùng lại `docker compose up -d --build` để cập nhật. Việc khởi động lại máy chủ làm mất phiên đang xử lý, nên cập nhật ngoài giờ dùng chính.

## Quyền truy cập và tài nguyên

Mọi khách truy cập đều được tạo phiên bằng cookie HTTPS HttpOnly, SameSite Strict. Mỗi phiên có thể tải tệp và tạo bè độc lập. Không cần tài khoản. Kiểm tra quyền trên mọi thao tác đọc, phát, xuất và xóa. Khi tải lại trang, trình duyệt dùng sessionStorage để khôi phục dự án và kết nối lại với tác vụ trong tab đó. Khi tắt trình duyệt, dự án vẫn hết hạn tự động theo cấu hình. Phiên mới sau khi khởi động lại máy chủ cần tải lại bản thu.

Tệp video tương thích tới 2 GiB được trích âm thanh tại trình duyệt. Máy chủ công khai nhận tối đa 512 MiB mỗi yêu cầu, kể cả phần audio đã trích. Với video không tách được tại trình duyệt, giới hạn trực tiếp là 512 MiB. Audio tối đa 5 phút. Khi nghe, trình duyệt tương thích tải Opus, còn xuất WAV và ZIP dùng các stem gốc. Máy chủ nhận mức âm lượng và pan khi xuất mix, không yêu cầu gửi lại WAV.

Tối đa hai tác vụ tạo bè đồng thời theo mặc định, với hàng đợi riêng cho giải mã tệp. Tổng số tác vụ đang tải, chạy hoặc chờ tối đa 12, tối đa 24 dự án được giữ trong bộ nhớ quản lý. Mỗi phiên tối đa 3 dự án, 1 lần tạo bè đang chạy hoặc chờ. Giới hạn tải lên 10 lần/phút theo địa chỉ IP. Mặc định xóa sau 60 phút không hoạt động, quét mỗi phút. Dữ liệu tạm lưu trong Docker volume jobs, chứng chỉ lưu trong certs. Không bật nhật ký truy cập chứa tên tệp.

## Giới hạn mở rộng

Ứng dụng chỉ giữ bản phân tích của hai dự án gần nhất trong RAM. Các khối giọng đã tách được lưu trên đĩa để dùng lại. Khi một dự án rời bộ nhớ đệm, lần tạo bè tiếp theo cần phân tích lại cao độ. Thử nghiệm thực tế với hai bài ngắn có thể dùng nhiều RAM khi chạy đồng thời.

Chạy đúng một tiến trình Uvicorn cho mỗi máy chủ độc lập. Hàng đợi, khóa phiên và bộ nhớ phân tích nằm trong tiến trình. Tăng BEHAT_WORKERS khi có đủ RAM và CPU, điều chỉnh BEHAT_THREADS để tổng số luồng xử lý không vượt quá CPU có sẵn. Theo dõi `docker stats` và `docker system df` khi thử tải. Đặt giới hạn dung lượng cho volume bằng công cụ quản lý đĩa của máy chủ nếu cần.

Nếu cần nhiều máy chủ dùng chung tên miền, phải bổ sung kho phiên và hàng đợi chung, lưu trữ riêng theo dự án và điều phối các worker. Bản này đã kiểm tra nhiều phiên đồng thời trên một máy. Thử nghiệm 6 phiên với tệp ngắn không xác định số người tối đa cho bài dài.
