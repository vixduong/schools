from django.urls import path

from . import views

urlpatterns = [
    path(
        "classes/<int:pk>/days/<str:on>/attendance/",
        views.DayAttendanceView.as_view(),
        name="day-attendance",
    ),
]
