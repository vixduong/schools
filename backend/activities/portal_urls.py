from django.urls import path

from . import portal_views as views

urlpatterns = [
    path(
        "children/<int:pk>/activities/",
        views.ChildActivitiesView.as_view(),
        name="portal-child-activities",
    ),
    path(
        "children/<int:pk>/activities/<int:activity>/register/",
        views.RegisterView.as_view(),
        name="portal-child-activity-register",
    ),
    path(
        "children/<int:pk>/activities/<int:activity>/withdraw/",
        views.WithdrawView.as_view(),
        name="portal-child-activity-withdraw",
    ),
    path(
        "children/<int:pk>/activities/<int:activity>/consent/",
        views.ConsentView.as_view(),
        name="portal-child-activity-consent",
    ),
]
