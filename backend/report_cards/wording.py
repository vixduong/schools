"""The Vietnamese of a report card's files, as the screen says it (frontend `lib/conduct.ts`,
`lib/results.ts`). A code this file does not know raises: the file is not built."""

import re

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
# At Primary, as the Primary profile names them (frontend `lib/grades.ts`, `lib/results.ts`). Its
# completion is worded as `PROMOTION`.
ACHIEVEMENT = {"well_done": "Hoàn thành tốt", "done": "Hoàn thành", "not_done": "Chưa hoàn thành"}
ANNUAL_RATING = {"excellent": "Hoàn thành xuất sắc", **ACHIEVEMENT}
TRAIT_GROUP = {
    "quality": "Phẩm chất",
    "general_competency": "Năng lực chung",
    "specific_competency": "Năng lực đặc thù",
}
TRAIT_LEVEL = {"good": "Tốt", "met": "Đạt", "needs_effort": "Cần cố gắng"}
PRIMARY_AWARD = {
    "excellent": "Học sinh Xuất sắc",
    "outstanding": "Học sinh Tiêu biểu hoàn thành tốt trong học tập và rèn luyện",
}
GENDER = {"male": "Nam", "female": "Nữ"}
MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()
DATED = re.compile(rf"\((\d{{1,2}}) ({'|'.join(MONTHS)}) (\d{{4}})\)")


def source_name(source: str) -> str:
    """An assessment profile's source, which the database keeps in English, as the screens write
    it (`sourceName`, frontend `lib/messages.ts`)."""
    text = source.replace("Circular ", "Thông tư ", 1)
    text = text.replace(", amended by ", ", sửa đổi bởi ", 1)
    return DATED.sub(lambda m: f"({m[1]:0>2}/{MONTHS.index(m[2]) + 1:02}/{m[3]})", text, count=1)


def day(iso: str) -> str:
    """`2012-05-01` as `01/05/2012`."""
    return "/".join(reversed(iso.split("-")))
