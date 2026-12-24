from django.db import models
from django.db.models import Func, Q
from django.db.models.lookups import LessThanOrEqual

from schools.models import TenantModel

from .images import EXTENSIONS, MAX_PIXELS


class ContentImage(TenantModel):
    """An uploaded picture of rich content, as `re_encode` made it; an `image` node names it by id.
    Append-only: INSERT and SELECT only. Read by its uploader and by whoever may read content that
    uses it (`content/views.py`), never by an address of its own. Not audited: a row never changes
    and says itself who uploaded it and when."""

    file = models.FileField(max_length=255)
    content_type = models.CharField(max_length=20)
    sha256 = models.CharField(max_length=64)  # of the file as stored
    width = models.PositiveIntegerField()
    height = models.PositiveIntegerField()
    uploaded_by = models.ForeignKey(
        "accounts.Membership", on_delete=models.PROTECT, db_constraint=False, related_name="+"
    )
    uploaded_at = models.DateTimeField(
        db_default=Func(function="now", output_field=models.DateTimeField())
    )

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
