Thiết kế và rà soát UI/UX: thứ bậc thị giác, khoảng cách, typography, màu, trạng thái, khả năng truy cập, responsive.

# ui-ux-promax

## Khi nào dùng
- Người dùng nhờ thiết kế màn hình hoặc component mới, hoặc phàn nàn giao diện khó dùng.
- Cần rà soát (review) UI hiện có trước khi phát hành.
- Cần chốt màu, cỡ chữ, khoảng cách hoặc bố cục cho một trang.
- Không dùng cho việc thuần backend, API hay logic không có yếu tố hiển thị.

## Quy trình
1. Chốt mục tiêu người dùng và hành động chính của màn hình: một màn hình một việc chính.
2. Dựng cấu trúc trước: vùng nào quan trọng nhất, thứ tự đọc trên xuống, trái sang phải.
3. Chọn theo hệ thống, không chọn từng con số rời rạc:
   - Khoảng cách theo bước 4/8: 4, 8, 12, 16, 24, 32, 48.
   - Cỡ chữ: 12, 14, 16, 20, 24, 32; tối đa 3 cỡ trong một khối.
   - Màu: 1 màu nhấn, 1 nền, 1 chữ chính, 1 chữ phụ, 1 màu lỗi, 1 màu cảnh báo.
4. Thiết kế đủ trạng thái: mặc định, hover, focus, active, disabled, loading, rỗng, lỗi.
5. Nhãn nút dùng động từ cụ thể ("Lưu thay đổi"), không dùng "OK", "Submit", "Thực hiện".
6. Rà khả năng truy cập: tương phản ≥ 4.5:1 cho chữ thường, focus thấy được, không chỉ dùng màu để truyền đạt, mọi input có label.
7. Kiểm responsive ở 320, 768, 1280 px: không tràn ngang, không có chữ nhỏ hơn 12 px, vùng chạm ≥ 44×44 px.

## Checklist trước khi trả kết quả
- [ ] Có đúng một hành động chính, các hành động phụ nhạt hơn rõ rệt.
- [ ] Thứ bậc thể hiện bằng cỡ chữ hoặc độ đậm, không chỉ bằng màu.
- [ ] Mọi khoảng cách lấy từ cùng một thang, không có số lẻ tùy hứng (13, 17, 22).
- [ ] Có trạng thái rỗng và trạng thái lỗi, mỗi trạng thái nói người dùng nên làm gì tiếp.
- [ ] Không có chữ mồ côi, không cắt cụt nhãn nút, không có hai nút chính cạnh nhau.
- [ ] Tương phản đạt, focus thấy được khi bấm Tab.

## Cách trình bày kết quả
- Nếu viết code: đưa component chạy được kèm CSS hoặc biến theme thật, không đưa ảnh giả hay mô tả suông.
- Nếu review: gom vấn đề theo mức độ (chặn dùng, khó chịu, làm đẹp), mỗi mục một dòng: vấn đề, vì sao, cách sửa.
- Nếu tư vấn: chốt một phương án kèm lý do ngắn và một phương án thay thế.

## Lỗi thường gặp
- Nhồi nhiều hành động ngang hàng, không có nút chính.
- Dùng màu nhấn cho mọi thứ nên không còn nhấn được gì.
- Chữ xám nhạt trên nền trắng, không đọc được dưới nắng.
- Quên trạng thái loading: bấm nút xong màn hình không đổi gì.
