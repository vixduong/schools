"""A School's own rating schemes (docs/slices/1b-slice-5.md): the School admin defines them and
stops using them; the principal board reads them. What they give is read with the class results."""

from rest_framework import mixins, viewsets

from accounts.permissions import HasMembership
from permissions.drf import Can
from schools.views import database_rules

from . import serializers
from .models import RatingScheme


class RatingSchemeViewSet(
    mixins.ListModelMixin,
    mixins.CreateModelMixin,
    mixins.UpdateModelMixin,
    viewsets.GenericViewSet,
):
    permission_classes = [HasMembership, Can("school.configure", read=True)]
    queryset = RatingScheme.objects.order_by("name", "id")
    serializer_class = serializers.RatingSchemeSerializer

    def perform_create(self, serializer):
        with database_rules():
            serializer.save(created_by=self.request.membership)

    def perform_update(self, serializer):
        with database_rules():
            serializer.save()
