from django.urls import path

from . import views

urlpatterns = [
    path("images/", views.ImagesView.as_view(), name="content-images"),
    path("images/<int:pk>/", views.ImageView.as_view(), name="content-image"),
    path("figures/", views.FiguresView.as_view(), name="content-figures"),
    path("figures/<int:pk>/", views.FigureView.as_view(), name="content-figure"),
    path("files/", views.FilesView.as_view(), name="content-files"),
    path("files/<int:pk>/", views.FileView.as_view(), name="content-file"),
]
