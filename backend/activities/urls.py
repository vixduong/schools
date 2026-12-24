from django.urls import path

from . import views
from .models import Activity

urlpatterns = [
    path("activities/", views.ActivitiesView.as_view(), name="activities"),
    path("activities/leads/", views.LeadsView.as_view(), name="activity-leads"),
    path("activities/points/", views.ClassPointsView.as_view(), name="activity-class-points"),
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
    path(
        "activities/<int:pk>/registrations/<int:registration>/points/",
        views.ParticipantPointsView.as_view(),
        name="activity-registration-points",
    ),
    path(
        "activities/<int:pk>/sessions/<int:session>/marks/",
        views.SessionMarksView.as_view(),
        name="activity-session-marks",
    ),
    path(
        "activities/<int:pk>/adjustments/",
        views.AdjustPointsView.as_view(),
        name="activity-adjustments",
    ),
]
