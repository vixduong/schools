from django.urls import path

from . import views

urlpatterns = [
    path("report-cards/", views.ReportCardsView.as_view(), name="report-cards"),
    path("report-cards/make/", views.MakeReportCardsView.as_view(), name="report-cards-make"),
    path("report-cards/<int:pk>/", views.ReportCardView.as_view(), name="report-card"),
    path(
        "report-cards/<int:pk>/revoke/",
        views.RevokeReportCardView.as_view(),
        name="report-card-revoke",
    ),
]
