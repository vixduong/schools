from django.urls import path

from . import views

urlpatterns = [
    path("children/", views.ChildrenView.as_view(), name="portal-children"),
    path("children/<int:pk>/today/", views.ChildDayView.as_view(), name="portal-child-day"),
    path("children/<int:pk>/scores/", views.ChildScoresView.as_view(), name="portal-child-scores"),
    path(
        "children/<int:pk>/results/", views.ChildResultsView.as_view(), name="portal-child-results"
    ),
    path(
        "children/<int:pk>/report-cards/",
        views.ChildReportCardsView.as_view(),
        name="portal-child-report-cards",
    ),
    path(
        "children/<int:pk>/report-cards/<int:card>/pdf/",
        views.ChildReportCardFileView.as_view(),
        name="portal-child-report-card-pdf",
    ),
    path(
        "children/<int:pk>/transfer-consents/",
        views.ChildTransferConsentsView.as_view(),
        name="portal-child-transfer-consents",
    ),
    path(
        "children/<int:pk>/transfer-consents/<int:consent>/withdraw/",
        views.WithdrawTransferConsentView.as_view(),
        name="portal-child-transfer-consent-withdraw",
    ),
]
