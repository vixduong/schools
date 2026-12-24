from django.urls import path

from . import views

urlpatterns = [
    path("images/", views.ImagesView.as_view(), name="content-images"),
    path("images/<int:pk>/", views.ImageView.as_view(), name="content-image"),
]
