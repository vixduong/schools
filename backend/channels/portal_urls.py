from django.urls import path

from . import views

urlpatterns = [
    path("channels/", views.ChannelConsentsView.as_view(), name="portal-channels"),
    path("channels/<str:channel>/", views.ChannelConsentView.as_view(), name="portal-channel"),
]
