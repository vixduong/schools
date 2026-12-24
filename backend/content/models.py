from django.db import models
from django.db.models import Func, Q
from django.db.models.lookups import LessThanOrEqual

from schools.models import TenantModel

from .files import FORMATS
from .images import EXTENSIONS, MAX_PIXELS


class Stored(TenantModel):
    """A file that rich content names by id. Append-only: INSERT and SELECT only. Read by its
    uploader and by whoever may read content that uses it (`content/views.py`), never by an address
    of its own. Not audited: a row never changes and says itself who uploaded it and when."""

    file = models.FileField(max_length=255)
    sha256 = models.CharField(max_length=64)  # of the file as stored
    uploaded_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    uploaded_at = models.DateTimeField(
        db_default=Func(function="now", output_field=models.DateTimeField())
    )

    class Meta:
        abstract = True


class ContentImage(Stored):
    """An uploaded picture, as `re_encode` made it: of an `image` node, or the snapshot of a subject
    block."""

    content_type = models.CharField(max_length=20)
    width = models.PositiveIntegerField()
    height = models.PositiveIntegerField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="contentimage_school_id_key"),
            models.CheckConstraint(
                condition=Q(content_type__in=list(EXTENSIONS)),
                name="contentimage_type_is_known",
            ),
            models.CheckConstraint(
                condition=Q(width__gte=1, height__gte=1)
                & Q(LessThanOrEqual(models.F("width") * models.F("height"), MAX_PIXELS)),
                name="contentimage_size",
            ),
        ]

    def __str__(self):
        return f"{self.content_type} {self.pk}"


class ContentFigure(Stored):
    """An uploaded SVG, as `figures.reduce` wrote it anew: the snapshot of a board. Shown in an
    `<img>` only."""

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="contentfigure_school_id_key"),
        ]

    def __str__(self):
        return f"figure {self.pk}"


class ContentFile(Stored):
    """An uploaded molecule as it was sent, a PDB or SDF file by what is in it
    (`files.format_of`)."""

    format = models.CharField(max_length=3)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["school", "id"], name="contentfile_school_id_key"),
            models.CheckConstraint(
                condition=Q(format__in=FORMATS), name="contentfile_format_is_known"
            ),
        ]

    def __str__(self):
        return f"{self.format} {self.pk}"


# What the views, a document (`schema.uses`) and the tables of uses call each.
STORED: dict[str, type[Stored]] = {
    "image": ContentImage,
    "figure": ContentFigure,
    "file": ContentFile,
}
