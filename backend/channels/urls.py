from django.urls import path

from . import views

urlpatterns = [
    path("channels/", views.ChannelsView.as_view(), name="channels"),
    path("channels/usage/", views.ChannelUsageView.as_view(), name="channel-usage"),
    path("channels/<str:channel>/", views.ChannelView.as_view(), name="channel"),
    path("notices/<int:pk>/channels/", views.NoticeChannelsView.as_view(), name="notice-channels"),
    path(
        "notices/<int:pk>/channels/<str:channel>/",
        views.NoticeChannelSendView.as_view(),
        name="notice-channel-send",
    ),
]
