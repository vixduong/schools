from django.urls import path

from .portal_views import ChildTestResultsView

urlpatterns = [
    path(
        "children/<int:pk>/test-results/",
        ChildTestResultsView.as_view(),
        name="portal-child-test-results",
    ),
]
