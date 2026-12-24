from django.urls import path

from . import file_views, signing_views, transfer_views, views

urlpatterns = [
    path("report-cards/", views.ReportCardsView.as_view(), name="report-cards"),
    path("report-cards/make/", views.MakeReportCardsView.as_view(), name="report-cards-make"),
    path("report-cards/to-sign/", signing_views.ToSignView.as_view(), name="report-cards-to-sign"),
    path(
        "report-cards/build-files/",
        file_views.BuildFilesView.as_view(),
        name="report-cards-build-files",
    ),
    path("report-cards/files/", file_views.ClassFilesView.as_view(), name="report-cards-files"),
    path(
        "report-cards/<int:pk>/files/<str:kind>/",
        file_views.CardFileView.as_view(),
        name="report-card-file",
    ),
    path("report-cards/<int:pk>/", views.ReportCardView.as_view(), name="report-card"),
    path(
        "report-cards/<int:pk>/revoke/",
        views.RevokeReportCardView.as_view(),
        name="report-card-revoke",
    ),
    path("signing-requests/", signing_views.SigningRequestsView.as_view(), name="signing-requests"),
    path(
        "signing-requests/<int:pk>/",
        signing_views.SigningRequestView.as_view(),
        name="signing-request",
    ),
    path(
        "signer-credential/",
        signing_views.SignerCredentialView.as_view(),
        name="signer-credential",
    ),
    path(
        "signer-credential/school/",
        signing_views.SchoolSignerCredentialView.as_view(),
        name="signer-credential-school",
    ),
    path(
        "transfer-consents/",
        transfer_views.TransferConsentsView.as_view(),
        name="transfer-consents",
    ),
    path(
        "transfer-packages/",
        transfer_views.TransferPackagesView.as_view(),
        name="transfer-packages",
    ),
    path(
        "transfer-packages/<int:pk>/file/",
        transfer_views.TransferPackageFileView.as_view(),
        name="transfer-package-file",
    ),
]
