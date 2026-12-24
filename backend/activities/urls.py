from django.urls import path

from . import views
from .models import Activity

urlpatterns = [
    path("activities/", views.ActivitiesView.as_view(), name="activities"),
    path("activities/leads/", views.LeadsView.as_view(), name="activity-leads"),
    path("activities/<int:pk>/", views.ActivityView.as_view(), name="activity"),
    path(
        "activities/<int:pk>/open/",
        views.MoveActivityView.as_view(to=Activity.Status.OPEN),
        name="activity-open",
    ),
    path(
        "activities/<int:pk>/close/",
        views.MoveActivityView.as_view(to=Activity.Status.CLOSED),
        name="activity-close",
    ),
    path("activities/<int:pk>/cancel/", views.CancelActivityView.as_view(), name="activity-cancel"),
    path(
        "activities/<int:pk>/registrations/",
        views.RegistrationsView.as_view(),
        name="activity-registrations",
    ),
    path(
        "activities/<int:pk>/registrations/<int:registration>/remove/",
        views.RemoveRegistrationView.as_view(),
        name="activity-registration-remove",
    ),
]
