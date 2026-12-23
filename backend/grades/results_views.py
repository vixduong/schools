"""The class results (docs/slices/1b-slice-4.md): each student's learning rating, conduct, absences,
promotion and award, read by the class's homeroom teacher and the principal board."""

from drf_spectacular.utils import extend_schema
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from accounts.permissions import HasMembership
from permissions.drf import Can

from . import serializers
from .conduct_views import TERM_AND_CLASS, AskedMixin, asked_class, check_class
from .results_data import class_results


class ClassResultsView(AskedMixin, GenericAPIView):
    """Read as the conduct sheet is (`conduct.rate`), because it shows conduct."""

    permission_classes = [HasMembership, Can("conduct.rate", asked_class, read=True)]
    serializer_class = serializers.ClassResultsSerializer
    query = serializers.LockSemesterSerializer

    @extend_schema(parameters=TERM_AND_CLASS, responses=serializers.ClassResultsSerializer)
    def get(self, request):
        term, klass = self.asked(request)["term"], self.asked(request)["school_class"]
        check_class(klass, term)
        data = class_results(request, term, klass)
        return Response(serializers.ClassResultsSerializer(data).data)
