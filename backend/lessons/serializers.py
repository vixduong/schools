from rest_framework import serializers

from content.checks import MAX_ID
from content.serializers import DocumentField
from schools.models import Subject


class LessonItemSerializer(serializers.Serializer):
    """A lesson as the list shows it: one of its versions, without its content."""

    id = serializers.IntegerField(source="lesson_id")
    number = serializers.IntegerField()  # of the version
    title = serializers.CharField()
    chapter = serializers.CharField()
    subject = serializers.IntegerField(source="lesson.subject_id")
    subject_name = serializers.CharField(source="lesson.subject.name")
    grade_number = serializers.IntegerField(source="lesson.grade_number")
    author = serializers.IntegerField(source="lesson.author_id")
    author_name = serializers.CharField(source="lesson.author.account.display_name")
    archived = serializers.SerializerMethodField()
    made_at = serializers.DateTimeField()

    def get_archived(self, version) -> bool:
        return version.lesson.archived_at is not None


class LessonCanSerializer(serializers.Serializer):
    edit = serializers.BooleanField()  # a new version, archive, restore, publish, share
    withdraw = serializers.BooleanField()


class LessonSerializer(LessonItemSerializer):
    """A version of a lesson, for staff."""

    content = DocumentField(profile="lesson")
    latest = serializers.IntegerField()  # the number of the latest version: `expected` of a save
    shared_version = serializers.IntegerField(
        allow_null=True, help_text="The number of the version in the group library"
    )
    copies = serializers.IntegerField(
        allow_null=True, help_text="How often colleagues copied it; null for all but the author"
    )
    can = LessonCanSerializer()


class LessonInputSerializer(serializers.Serializer):
    title = serializers.CharField(max_length=200)
    chapter = serializers.CharField(max_length=200, allow_blank=True, required=False, default="")
    content = DocumentField(profile="lesson")


class CopyLessonSerializer(serializers.Serializer):
    """Where a lesson goes: `POST lessons/{id}/copy/`."""

    subject = serializers.PrimaryKeyRelatedField(queryset=Subject.objects.filter(is_active=True))
    grade_number = serializers.IntegerField(min_value=6, max_value=12)


class NewLessonSerializer(LessonInputSerializer, CopyLessonSerializer):
    """`POST lessons/`."""


class NewLessonVersionSerializer(LessonInputSerializer):
    """`POST lessons/{id}/versions/`. `expected` is the latest number the author saw."""

    expected = serializers.IntegerField()


class LessonRefusedSerializer(serializers.Serializer):
    """The 400 of a save: a field's own error; `content` as a question's (`unknown_node`,
    `image_not_found` and so on) or `bad_link`; `expected` `changed_meanwhile`; or `constraint`."""

    title = serializers.ListField(child=serializers.CharField(), required=False)
    content = serializers.ListField(child=serializers.CharField(), required=False)
    expected = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class LibraryQuerySerializer(serializers.Serializer):
    """Filters on a lesson and the version shown."""

    subject = serializers.IntegerField(required=False)
    grade = serializers.IntegerField(required=False)
    chapter = serializers.CharField(required=False)
    q = serializers.CharField(
        required=False, help_text="Words of the title or the content, without accents or case"
    )


class LessonQuerySerializer(LibraryQuerySerializer):
    """Filters on the lesson and its latest version."""

    archived = serializers.BooleanField(required=False, help_text="1: the archived ones only")


class LessonVersionQuerySerializer(serializers.Serializer):
    version = serializers.IntegerField(required=False, min_value=1)


# --- the group library ----------------------------------------------------------------------------
# Every field by name, of the shared version, and nothing of a later draft or of who copied.


class LibraryItemSerializer(serializers.Serializer):
    id = serializers.IntegerField(source="lesson_id")
    title = serializers.CharField(source="version.title")
    chapter = serializers.CharField(source="version.chapter")
    subject = serializers.IntegerField(source="lesson.subject_id")
    subject_name = serializers.CharField(source="lesson.subject.name")
    grade_number = serializers.IntegerField(source="lesson.grade_number")
    author = serializers.IntegerField(source="lesson.author_id")
    author_name = serializers.CharField(source="lesson.author.account.display_name")
    shared_at = serializers.DateTimeField(source="at")


class LibraryLessonSerializer(LibraryItemSerializer):
    content = DocumentField(profile="lesson", source="version.content")


class ShareLessonSerializer(serializers.Serializer):
    """`POST lessons/{id}/share/`: the number of the version colleagues see from now on."""

    version = serializers.IntegerField()


class ShareRefusedSerializer(serializers.Serializer):
    """The 400 of sharing: `version` `not_found`, or its own error."""

    version = serializers.ListField(child=serializers.CharField())


class CopyRefusedSerializer(serializers.Serializer):
    """The 400 of a copy: a field's own error, or `constraint`."""

    subject = serializers.ListField(child=serializers.CharField(), required=False)
    grade_number = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


# --- giving it to classes -------------------------------------------------------------------------


class LessonPublicationSerializer(serializers.Serializer):
    """What a class was given last. It reads that version from `visible_from` on, or nothing once
    it is withdrawn."""

    school_class = serializers.IntegerField(source="school_class_id")
    school_class_name = serializers.CharField(source="school_class.name")
    version = serializers.IntegerField(source="version.number")
    visible_from = serializers.DateField()
    at = serializers.DateTimeField()
    withdrawn_at = serializers.DateTimeField(allow_null=True)


class LessonClassesSerializer(serializers.Serializer):
    """`POST lessons/{id}/withdraw/`."""

    classes = serializers.ListField(
        child=serializers.IntegerField(min_value=1, max_value=MAX_ID), allow_empty=False
    )


class PublishLessonSerializer(LessonClassesSerializer):
    """`POST lessons/{id}/publish/`: the number of a version, for each of the classes."""

    version = serializers.IntegerField()
    visible_from = serializers.DateField(required=False, help_text="Left out: today")


class LessonPublicationRefusedSerializer(serializers.Serializer):
    """The 400 of publishing and withdrawing, all classes or none: a field's own error; `version`
    `not_found`; `classes` `not_published`; or `constraint`: `lessonpublication_fits` (another
    Grade or School year), `lessonpublication_taught` (the author does not teach it there today)."""

    classes = serializers.JSONField(required=False)
    version = serializers.ListField(child=serializers.CharField(), required=False)
    visible_from = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


# --- what a student is given ----------------------------------------------------------------------
# Every field by name, of the published version, and nothing of a later draft or its number.


class MyLessonItemSerializer(serializers.Serializer):
    id = serializers.IntegerField(source="lesson_id")
    title = serializers.CharField(source="version.title")
    subject = serializers.IntegerField(source="lesson.subject_id")
    subject_name = serializers.CharField(source="lesson.subject.name")
    chapter = serializers.CharField(source="version.chapter")
    visible_from = serializers.DateField()


class MyLessonSerializer(MyLessonItemSerializer):
    content = DocumentField(profile="lesson", source="version.content")


class MyLessonQuerySerializer(serializers.Serializer):
    subject = serializers.IntegerField(required=False)
