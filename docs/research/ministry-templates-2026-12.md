# Ministry templates and specifications, December 2026

Second attempt at `.scratch/school-platform/issues/12-obtain-ministry-specs.md`, by web search on 2026-12-25. **Result: phase 1b slice 9 (the Ministry export) stays blocked.** Pages were read through a fetch tool that summarises, so check wording against the original. What was known before is in `digital-report-card.md` and `national-education-database.md`.

| Question | What was found | Source |
|---|---|---|
| Excel import templates (students, staff, classes, results) | Only behind a School's own sign-in. No official public copy, no official list of columns | https://truong.csdl.moet.gov.vn/Login.aspx |
| Digital report card, rule in force | Circular 70/2026/TT-BGDĐT, in force from 2026-10-08. Structure and exchange standard are "set by the Ministry" (Art. 14.4) | https://phapluat.gov.vn/legal-documents/528376d0-a80b-11f1-a998-e172bcddad8c |
| Digital report card, XML | Decision 3016/QĐ-BGDĐT (2025-10-31) ended by its own Art. 3 on 2026-09-01. No successor found | luatvietnam.vn (secondary copy) |
| Data standard | Decision 4998/QĐ-BGDĐT (2021-12-31). Its annexes were not read (a PDF over 10 MB) | https://tmu.edu.vn/van-ban-quan-ly/4998qd-bgddt-751 |
| Education database | Circular 111/2026/TT-BGDĐT, in force from 2027-02-05. Whether it replaces Circular 42/2021 was not confirmed on the Government portal | https://vanban.chinhphu.vn/?classid=1&docid=220775&pageid=27160 |
| How a vendor connects; private Schools | Nothing official found | |

## Decision

Nothing is built on guessed columns: a file that the Ministry's site refuses, or takes wrongly, is worse than none. The report card's XML keeps its own structure and is not called a Ministry format. A School that has an account can download the templates in minutes; that is the shortest way.

## Letter for the School to send

> Kính gửi: Sở Giáo dục và Đào tạo
>
> Trường chúng tôi đang chuẩn bị phần mềm quản lý trường học kết nối với cơ sở dữ liệu ngành giáo dục. Kính đề nghị Sở cung cấp hoặc hướng dẫn:
>
> 1. Các file mẫu Excel nhập liệu năm học 2026-2027 (học sinh, giáo viên và nhân viên, lớp học, kết quả học tập; đầu năm, giữa năm, cuối năm), kèm danh mục mã.
> 2. Quy định kỹ thuật về học bạ số theo khoản 4 Điều 14 Thông tư 70/2026/TT-BGDĐT (cấu trúc XML, trường dữ liệu, ký số, API). Quyết định 3016/QĐ-BGDĐT đã hết hiệu lực ngày 01/9/2026; văn bản nào thay thế?
> 3. Thông tư 111/2026/TT-BGDĐT có thay thế Thông tư 42/2021/TT-BGDĐT không, và từ ngày nào?
> 4. Thủ tục, đầu mối và môi trường thử nghiệm để đơn vị cung cấp phần mềm kết nối API.
> 5. Trường tư thục có dùng cùng kênh kết nối và cùng cách đăng ký chứng thư số với trường công lập không? Thủ tục đăng ký chứng thư số của trường với Sở.
>
> Trân trọng cảm ơn.

Put what arrives in `docs/external/` and note it in the ticket.
