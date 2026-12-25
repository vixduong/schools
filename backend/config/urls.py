from django.urls import include, path
from drf_spectacular.views import SpectacularAPIView

urlpatterns = [
    path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
    path("api/auth/", include("accounts.urls")),
    path("api/setup/", include("schools.urls")),
    path("api/setup/", include("audit.urls")),
    path("api/setup/", include("timetable.urls")),
    path("api/setup/", include("grades.urls")),
    path("api/setup/", include("report_cards.urls")),
    path("api/setup/", include("notices.urls")),
    path("api/setup/", include("activities.urls")),
    path("api/setup/", include("channels.urls")),
    path("api/portal/", include("portal.urls")),
    path("api/portal/", include("activities.portal_urls")),
    path("api/portal/", include("channels.portal_urls")),
    path("api/portal/", include("online_tests.portal_urls")),
    path("api/portal/", include("preschool.portal_urls")),
    path("api/content/", include("content.urls")),
    path("api/online-tests/", include("online_tests.urls")),
    path("api/preschool/", include("preschool.urls")),
    path("api/", include("lessons.urls")),
    path("api/", include("exports.urls")),
]
