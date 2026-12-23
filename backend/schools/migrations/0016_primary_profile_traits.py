from django.db import migrations

# The qualities and competencies of Circular 27/2020 (Art. 5.1.b, docs/slices/2-slice-2.md), added
# in place to the Primary versions. Whether Grades 1 and 2 are asked for technology and informatics
# was not found: every Grade is asked for all fifteen (P8). `apply` and `revert` are idempotent.
GROUPS = {
    "quality": [
        ("patriotism", "Yêu nước"),
        ("kindness", "Nhân ái"),
        ("diligence", "Chăm chỉ"),
        ("honesty", "Trung thực"),
        ("responsibility", "Trách nhiệm"),
    ],
    "general_competency": [
        ("autonomy", "Tự chủ và tự học"),
        ("communication", "Giao tiếp và hợp tác"),
        ("problem_solving", "Giải quyết vấn đề và sáng tạo"),
    ],
    "specific_competency": [
        ("language", "Ngôn ngữ"),
        ("numeracy", "Tính toán"),
        ("science", "Khoa học"),
        ("technology", "Công nghệ"),
        ("informatics", "Tin học"),
        ("aesthetics", "Thẩm mĩ"),
        ("physical", "Thể chất"),
    ],
}
TRAITS = {
    "traits": [
        {"code": code, "group": group, "name": name}
        for group, traits in GROUPS.items()
        for code, name in traits
    ],
    "trait_levels": [
        {"code": "good", "name": "Tốt"},
        {"code": "met", "name": "Đạt"},
        {"code": "needs_effort", "name": "Cần cố gắng"},
    ],
}


def apply(apps, schema_editor):
    """Global table, so no school_scope."""
    version = apps.get_model("schools", "AssessmentProfileVersion")
    for row in version.objects.filter(level_kind="primary"):
        if "traits" not in row.rules:
            row.rules = {**row.rules, **TRAITS}
            row.save(update_fields=["rules"])


def revert(apps, schema_editor):
    version = apps.get_model("schools", "AssessmentProfileVersion")
    for row in version.objects.filter(level_kind="primary"):
        if "traits" in row.rules:
            row.rules = {k: v for k, v in row.rules.items() if k not in TRAITS}
            row.save(update_fields=["rules"])


class Migration(migrations.Migration):
    dependencies = [("schools", "0015_primary_code_other")]

    operations = [migrations.RunPython(apply, revert)]
