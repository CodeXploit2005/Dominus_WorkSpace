Viết tài liệu và báo cáo kỹ thuật gọn, chặt, có cấu trúc: đọc một lượt là hiểu và làm được ngay.

# ponytail

## Khi nào dùng
- Cần viết README, changelog, mô tả pull request, quyết định kiến trúc (ADR), runbook hoặc báo cáo sự cố.
- Cần tóm tắt một thay đổi kỹ thuật cho người không đọc code.
- Câu trả lời đang dài mà thiếu thông tin: cần siết lại trước khi gửi.
- Không dùng cho nội dung quảng cáo hay văn bản sáng tạo.

## Quy trình
1. Chốt người đọc và việc họ cần làm sau khi đọc, viết thành một câu trước khi bắt đầu.
2. Chọn khung theo loại tài liệu:
   - README: là gì → cài thế nào → chạy thử một lệnh → cấu hình → gỡ lỗi.
   - Changelog: Thêm / Sửa / Bỏ / Đổi hành vi / Lỗi đã biết.
   - ADR: bối cảnh → các phương án đã cân nhắc → quyết định → hậu quả.
   - Báo cáo sự cố: ảnh hưởng → mốc thời gian → nguyên nhân gốc → khắc phục → phòng ngừa.
3. Viết câu chủ động, ngắn, chủ ngữ rõ: "Script ghi đè file cấu hình" thay vì "File cấu hình bị ghi đè".
4. Mọi khẳng định phải có chứng cứ: lệnh đã chạy, số liệu, đường dẫn hoặc log. Chưa chắc thì ghi thẳng "chưa kiểm chứng".
5. Đưa code và lệnh vào block, bỏ phần thừa (dấu nhắc, prompt) để copy là chạy.
6. Đọc lại và xoá: câu dẫn nhập rỗng, lời cảm ơn, "như chúng ta đã biết", các từ làm mềm ("có thể", "có lẽ") khi thực ra là chắc chắn.

## Checklist
- [ ] Tiêu đề nói được nội dung, không phải "Tài liệu kỹ thuật".
- [ ] Đoạn đầu trả lời được: cái này là gì, dùng khi nào.
- [ ] Có ví dụ chạy được, không phải ví dụ giả.
- [ ] Không còn chỗ nào bỏ trống hay hẹn "sẽ cập nhật sau".
- [ ] Độ dài tỉ lệ với độ phức tạp: mô tả một hàm thì vài dòng, không phải vài trang.
- [ ] Số liệu, phiên bản, đường dẫn khớp với thực tế trong repo.

## Giọng văn
- Trung tính, thẳng, không tự khen: bỏ "rất", "cực kỳ", "hoàn hảo".
- Thể chủ động, thì hiện tại. Giữ tiếng Anh cho thuật ngữ không có bản dịch tự nhiên.
- Nêu giới hạn thật: cái gì chưa làm, cái gì chưa kiểm thử.

## Lỗi thường gặp
- Viết lại code bằng lời thay vì giải thích vì sao nó như vậy.
- Trộn nhiều chủ đề trong một mục.
- Không nêu phiên bản hay điều kiện tiên quyết khiến người đọc làm theo bị lỗi.
