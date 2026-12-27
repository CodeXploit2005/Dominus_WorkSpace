# Dominus Workspace

Ứng dụng Electron cho Windows hỗ trợ trò chuyện với mô hình AI, chỉnh sửa mã trong thư mục dự án và phối hợp nhiều agent.

## Chạy từ mã nguồn

Cài Git và Node.js 22 LTS kèm npm. Trong PowerShell, chạy các lệnh sau.

```powershell
git clone https://github.com/CodeXploit2005/Dominus_WorkSpace.git
cd Dominus_WorkSpace
npm ci
npm start
```

Lần chạy đầu, mở **Menu → Kết nối API** để cấu hình nhà cung cấp tương thích OpenAI hoặc máy chủ LM Studio đang chạy. Chọn model trong ứng dụng.

- **Chat** dùng để hỏi đáp.
- **Workspace** đọc và chỉnh sửa tệp trong thư mục đã chọn. Dùng thư mục thử nghiệm hoặc commit các thay đổi hiện tại trước khi giao việc. Một số dự án Next.js có thể tự cài gói và chạy build.
- **Multi-Agent** cho phép cấu hình Leader, Worker và Tester.

Khi dùng nhà cung cấp từ xa, nội dung yêu cầu và các trích đoạn mã liên quan có thể được gửi đến nhà cung cấp. Chỉ mở dự án tin cậy và kiểm tra các thao tác trước khi duyệt.

## Kiểm tra

```powershell
npm run build:ui
npm run check-pack
node --test tests/test-workspace-delivery.cjs tests/test-workspace-skills.cjs tests/test-ma-scheduling.cjs
```

## Đóng gói cho Windows

```powershell
npm run vendor
npm run dist
```

Bộ cài được tạo trong thư mục `dist`. Kho mã nguồn không kèm khóa API, dữ liệu phiên, mẫu cá nhân hay bộ cài đã biên dịch.
