from django.urls import path

from .views import ExportFileView, ExportsView, ExportView

urlpatterns = [
    path("exports/", ExportsView.as_view(), name="exports"),
    path("exports/<int:pk>/", ExportView.as_view(), name="export"),
    path("exports/<int:pk>/file/", ExportFileView.as_view(), name="export-file"),
]
