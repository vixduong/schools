"""The Vietnamese of a report card's files, as the screen says it (frontend `lib/conduct.ts`,
`lib/results.ts`). A code this file does not know raises: the file is not built."""

LEVEL = {"good": "Tốt", "fair": "Khá", "pass": "Đạt", "fail": "Chưa đạt"}
RESULT = {"pass": "Đạt", "fail": "Chưa đạt"}
PROMOTION = {
    "promoted": "Được lên lớp",
    "completed": "Hoàn thành chương trình",
    "pending": "Chờ xét lại",
}
PENDING_REASON = {
    "learning": "Kết quả học tập chưa đạt",
    "conduct": "Kết quả rèn luyện chưa đạt",
    "absence": "Nghỉ học quá số buổi cho phép",
}
AWARD = {"excellent": "Học sinh Xuất sắc", "good": "Học sinh Giỏi"}
GENDER = {"male": "Nam", "female": "Nữ"}


def day(iso: str) -> str:
    """`2012-05-01` as `01/05/2012`."""
    return "/".join(reversed(iso.split("-")))
