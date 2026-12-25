"""AssessmentProfileVersion: a global table the app role can only read, seeded by migration."""

import decimal
import importlib
from datetime import date

import pytest
from django.apps import apps
from django.db import IntegrityError, ProgrammingError, connection, transaction

from schools.models import AssessmentProfileVersion
from schools.tests.factories import make_class, make_preschool_class
from tenancy.rls import school_scope

D = date
seed_migration = importlib.import_module(
    "schools.migrations.0004_seed_secondary_assessment_profile"
)
start_migration = importlib.import_module("schools.migrations.0007_secondary_profile_from_2024")
conduct_migration = importlib.import_module("schools.migrations.0012_secondary_profile_conduct")
ratings_migration = importlib.import_module("schools.migrations.0013_secondary_profile_ratings")
primary_migration = importlib.import_module(
    "schools.migrations.0014_primary_profile_and_subject_codes"
)
traits_migration = importlib.import_module("schools.migrations.0016_primary_profile_traits")
primary_ratings_migration = importlib.import_module(
    "schools.migrations.0017_primary_profile_ratings"
)
preschool_migration = importlib.import_module("schools.migrations.0020_preschool_profile")
KINDS = ("lower_secondary", "upper_secondary")


FUTURE = D(2030, 1, 1)


def version(kind="primary", start=FUTURE, end=None):
    return AssessmentProfileVersion.objects.create(
        level_kind=kind, effective_from=start, effective_to=end, source="test", rules={"schema": 1}
    )


@pytest.fixture
def seeded(db):
    """The rows the migrations seed, rebuilt by running their data steps: transactional tests
    flush the table (and `--reuse-db` keeps it flushed), so the rows cannot be assumed to be
    there. Rolled back with the test."""
    AssessmentProfileVersion.objects.all().delete()
    seed_migration.seed(apps, None)
    start_migration.apply(apps, None)
    conduct_migration.apply(apps, None)
    ratings_migration.apply(apps, None)


def test_lower_and_upper_secondary_are_seeded_from_circular_22_2021(seeded):
    versions = AssessmentProfileVersion.objects.order_by("level_kind")
    assert [v.level_kind for v in versions] == list(KINDS)
    for v in versions:
        assert (v.effective_from, v.effective_to) == (D(2024, 9, 5), None)
        assert "Circular 22/2021" in v.source
        rules = v.rules
        assert (rules["verified"], rules["effective_from_assumed"]) == ("ocr", True)
        assert rules["weights"] == {"regular": 1, "mid_term": 2, "end_term": 3}
        assert rules["scale"] == {
            "max": 10,
            "decimals": 1,
            "rounding": "half_up",
            "rounding_assumed": True,
        }
        bands = rules["regular_assessments"]["scored_by_periods_per_year"]
        assert [(b["up_to"], b["count"]) for b in bands] == [(35, 2), (70, 3), (None, 4)]
        assert rules["year_average"]["weights"] == {"semester_1": 1, "semester_2": 2}
        ratings = {r["name"]: r for r in rules["learning_ratings"]}
        assert list(ratings) == ["Tốt", "Khá", "Đạt", "Chưa đạt"]
        assert ratings["Tốt"]["every_scored_at_least"] == 6.5
        assert ratings["Tốt"]["scored_at_least"] == {"subjects": 6, "score": 8.0}
        assert ratings["Khá"]["scored_at_least"] == {"subjects": 6, "score": 6.5}
        assert ratings["Đạt"]["no_scored_below"] == 3.5
        assert ratings["Đạt"]["comment_subjects_not_passed_max"] == 1
        assert rules["year_average_uses_rounded_semester_averages"] is True
        assert getattr(decimal, rules["rounding"]) == decimal.ROUND_HALF_UP
        assert len(rules["not_modelled"]) == 2
        assert rules["conduct"]["levels"] == ["good", "fair", "pass", "fail"]
        assert set(rules["conduct"]["year"]) == set(rules["conduct"]["levels"])
        assert rules["schema"] == 2
        assert {name: r["code"] for name, r in ratings.items()} == {
            "Tốt": "good",
            "Khá": "fair",
            "Đạt": "pass",
            "Chưa đạt": "fail",
        }
        assert rules["learning_lift"] == {"references": ["good", "fair"], "min_drop": 2, "raise": 1}
        assert rules["promotion"] == {
            "learning_min": "pass",
            "conduct_min": "pass",
            "absent_sessions_max": 45,
            "absence_session": "half_day",
        }
        assert [
            (a["code"], a["name"], a["learning"], a["conduct"], a["scored_at_least"])
            for a in rules["awards"]
        ] == [
            ("excellent", "Học sinh Xuất sắc", "good", "good", {"subjects": 6, "score": 9.0}),
            ("good", "Học sinh Giỏi", "good", "good", None),
        ]
        assert "rating_adjustment" in rules  # the circular's words stay beside the lift


def test_the_rating_rules_are_added_once_and_can_be_reverted(seeded):
    def rows():
        return list(
            AssessmentProfileVersion.objects.order_by("level_kind").values_list("rules", flat=True)
        )

    applied = rows()
    assert all("learning_lift" in rules for rules in applied)
    ratings_migration.apply(apps, None)  # nothing left to update
    assert rows() == applied
    ratings_migration.revert(apps, None)
    ratings_migration.revert(apps, None)
    for rules in rows():
        assert rules["schema"] == 1 and "conduct" in rules
        assert not {"learning_lift", "promotion", "awards"} & set(rules)
        assert all("code" not in rating for rating in rules["learning_ratings"])
    ratings_migration.apply(apps, None)
    assert rows() == applied


def test_the_conduct_table_is_added_once_and_can_be_reverted(seeded):
    def rows():
        return list(
            AssessmentProfileVersion.objects.order_by("level_kind").values_list("rules", flat=True)
        )

    applied = rows()
    conduct_migration.apply(apps, None)  # nothing left to update
    assert rows() == applied
    conduct_migration.revert(apps, None)
    assert all("conduct" not in rules and "rounding" in rules for rules in rows())
    conduct_migration.apply(apps, None)
    assert rows() == applied


def test_the_traits_are_added_to_primary_once_and_can_be_reverted(seeded):
    def rows():
        return dict(AssessmentProfileVersion.objects.values_list("level_kind", "rules"))

    primary_migration.seed(apps, None)
    before = rows()
    traits_migration.apply(apps, None)
    applied = rows()
    traits_migration.apply(apps, None)  # nothing left to update
    assert rows() == applied
    rules = applied["primary"]
    assert [(t["code"], t["name"]) for t in rules["traits"]] == [
        ("patriotism", "Yêu nước"),
        ("kindness", "Nhân ái"),
        ("diligence", "Chăm chỉ"),
        ("honesty", "Trung thực"),
        ("responsibility", "Trách nhiệm"),
        ("autonomy", "Tự chủ và tự học"),
        ("communication", "Giao tiếp và hợp tác"),
        ("problem_solving", "Giải quyết vấn đề và sáng tạo"),
        ("language", "Ngôn ngữ"),
        ("numeracy", "Tính toán"),
        ("science", "Khoa học"),
        ("technology", "Công nghệ"),
        ("informatics", "Tin học"),
        ("aesthetics", "Thẩm mĩ"),
        ("physical", "Thể chất"),
    ]
    assert [t["group"] for t in rules["traits"]] == ["quality"] * 5 + ["general_competency"] * 3 + [
        "specific_competency"
    ] * 7
    assert [(lv["code"], lv["name"]) for lv in rules["trait_levels"]] == [
        ("good", "Tốt"),
        ("met", "Đạt"),
        ("needs_effort", "Cần cố gắng"),
    ]
    assert all("traits" not in applied[kind] for kind in KINDS)
    traits_migration.revert(apps, None)
    traits_migration.revert(apps, None)
    assert rows() == before


def test_the_annual_ratings_are_added_to_primary_once_and_can_be_reverted(seeded):
    def rows():
        return dict(AssessmentProfileVersion.objects.values_list("level_kind", "rules"))

    primary_migration.seed(apps, None)
    traits_migration.apply(apps, None)
    before = rows()
    primary_ratings_migration.apply(apps, None)
    applied = rows()
    primary_ratings_migration.apply(apps, None)  # nothing left to update
    assert rows() == applied
    rules = applied["primary"]
    assert [
        (r["code"], r["name"], r.get("subjects"), r.get("traits"), r.get("tests_at_least"))
        for r in rules["annual_ratings"]
    ] == [
        ("excellent", "Hoàn thành xuất sắc", ["well_done"], ["good"], 9),
        ("well_done", "Hoàn thành tốt", ["well_done"], ["good"], 7),
        ("done", "Hoàn thành", ["well_done", "done"], ["good", "met"], 5),
        ("not_done", "Chưa hoàn thành", None, None, None),
    ]
    assert [r.get("otherwise", False) for r in rules["annual_ratings"]] == [False] * 3 + [True]
    assert rules["completion_min"] == "done"
    assert [
        (a["code"], a["name"], a["rating"], a.get("entered", False)) for a in rules["awards"]
    ] == [
        ("excellent", "Học sinh Xuất sắc", "excellent", False),
        (
            "outstanding",
            "Học sinh Tiêu biểu hoàn thành tốt trong học tập và rèn luyện",
            "well_done",
            True,
        ),
    ]
    assert all(applied[kind] == before[kind] for kind in KINDS)
    primary_ratings_migration.revert(apps, None)
    primary_ratings_migration.revert(apps, None)
    assert rows() == before


def test_primary_is_seeded_from_circular_27_2020(seeded):
    for _ in range(2):  # once, however often it runs
        primary_migration.seed(apps, None)
    versions = AssessmentProfileVersion.objects.filter(level_kind="primary")
    assert [(v.effective_from, v.effective_to) for v in versions] == [(D(2024, 9, 5), None)]
    (primary,) = versions
    assert primary.source == "Circular 27/2020/TT-BGDĐT, amended by 89/2026"
    rules = primary.rules
    assert (rules["schema"], rules["form"], primary.form) == (1, "primary", "primary")
    assert (rules["verified"], rules["effective_from_assumed"]) == ("ocr", True)
    assert [(a["code"], a["short"], a["name"]) for a in rules["achievement_levels"]] == [
        ("well_done", "T", "Hoàn thành tốt"),
        ("done", "H", "Hoàn thành"),
        ("not_done", "C", "Chưa hoàn thành"),
    ]
    assert rules["test_scale"] == {"min": 1, "max": 10, "decimals": 0}
    # Art. 7.1.b: every Grade a subject has a test in, at each checkpoint.
    assert rules["tests"] == {
        "mid_term": {"vietnamese": [4, 5], "maths": [4, 5]},
        "end_term": {
            "vietnamese": [1, 2, 3, 4, 5],
            "maths": [1, 2, 3, 4, 5],
            "foreign_language_1": [3, 4, 5],
            "history_geography": [4, 5],
            "science": [4, 5],
            "informatics_technology": [3, 4, 5],
        },
    }
    assert len(rules["not_modelled"]) == 3
    # The versions without a `form` are secondary, and none of them changed.
    others = AssessmentProfileVersion.objects.exclude(level_kind="primary")
    assert [(v.level_kind, v.form) for v in others.order_by("level_kind")] == [
        (kind, "secondary") for kind in KINDS
    ]
    assert all("form" not in v.rules for v in others)


def test_preschool_is_seeded_from_the_curriculum(seeded):
    for _ in range(2):  # once, however often it runs
        preschool_migration.seed(apps, None)
    [version] = AssessmentProfileVersion.objects.filter(level_kind="preschool")
    # The day Circular 51/2020, the last amendment of the curriculum, came into force.
    assert (version.effective_from, version.effective_to) == (D(2021, 3, 31), None)
    assert version.source == "Circular 17/2009/TT-BGDĐT, amended by 28/2016 and 51/2020"
    assert version.form == "observation"
    assert version.rules == {
        "schema": 1,
        "form": "observation",
        "verified": "mirror",
        "domains": [
            {"code": "physical", "name": "Thể chất"},
            {"code": "cognition", "name": "Nhận thức"},
            {"code": "language", "name": "Ngôn ngữ"},
            {"code": "social", "name": "Tình cảm và kỹ năng xã hội"},
            {"code": "aesthetic", "name": "Thẩm mĩ"},
        ],
        "stage_kinds": ["theme", "month", "year_end"],
        "not_modelled": ["expected outcomes per age", "the pilot curriculum of 2026"],
    }


def test_what_reads_scores_never_gets_the_observation_form(schools, seeded):
    preschool_migration.seed(apps, None)
    with school_scope(schools[0].pk):
        nursery, secondary = make_preschool_class(schools[0]), make_class(schools[0])
        found = {
            klass.name: (
                AssessmentProfileVersion.in_force_for(klass),
                AssessmentProfileVersion.observation_for(klass),
            )
            for klass in (nursery, secondary)
        }
    scored, observed = found[nursery.name]
    assert scored is None
    assert observed.form == "observation"
    scored, observed = found[secondary.name]
    assert (scored.form, observed) == ("secondary", None)


def test_a_school_year_before_the_first_version_finds_none(seeded):
    """Circular 22/2021 applies to every grade from 2024-09-05: earlier dates fail closed."""
    for kind in KINDS:
        found = AssessmentProfileVersion.objects.filter(
            level_kind=kind, effective_from__lte=D(2024, 9, 4)
        )
        assert not found.exists()


def test_the_2024_start_is_applied_once_and_can_be_reverted(seeded):
    def rows():
        return list(
            AssessmentProfileVersion.objects.order_by("level_kind").values_list(
                "level_kind", "effective_from", "rules"
            )
        )

    applied = rows()
    start_migration.apply(apps, None)  # nothing left to update
    assert rows() == applied
    start_migration.revert(apps, None)
    assert {effective_from for _, effective_from, _ in rows()} == {D(2021, 9, 5)}
    assert all("rounding" not in rules for _, _, rules in rows())
    start_migration.apply(apps, None)
    assert rows() == applied


def test_versions_of_one_level_kind_cannot_overlap(seeded):
    version(start=D(2030, 1, 1), end=D(2030, 12, 31))
    version(start=D(2031, 1, 1))  # adjacent
    version("preschool", D(2030, 6, 1))  # another kind
    for start, end in ((D(2030, 12, 31), D(2031, 1, 1)), (D(2029, 1, 1), D(2030, 1, 1))):
        with (
            pytest.raises(IntegrityError, match="assessmentprofileversion_no_overlap"),
            transaction.atomic(),
        ):
            version(start=start, end=end)
    # The seeded Lower Secondary version is open-ended: nothing may start after it unless it ends.
    with (
        pytest.raises(IntegrityError, match="assessmentprofileversion_no_overlap"),
        transaction.atomic(),
    ):
        version("lower_secondary", D(2030, 1, 1))


@pytest.mark.django_db
def test_a_version_cannot_end_before_it_starts():
    with pytest.raises(IntegrityError, match="assessmentprofileversion_ends_after_start"):
        with transaction.atomic():
            version(start=D(2030, 1, 2), end=D(2030, 1, 1))


@pytest.mark.usefixtures("as_app_role")
def test_the_app_role_can_only_read_them(schools):
    with connection.cursor() as cursor:
        cursor.execute("SELECT count(*) FROM schools_assessmentprofileversion")
        for sql in (
            "INSERT INTO schools_assessmentprofileversion"
            " (level_kind, effective_from, source, rules) VALUES ('primary', now(), 'x', '{}')",
            "UPDATE schools_assessmentprofileversion SET source = 'x'",
            "DELETE FROM schools_assessmentprofileversion",
        ):
            with pytest.raises(ProgrammingError, match="permission denied"):
                cursor.execute(sql)
