from django.urls import path

from . import views

urlpatterns = [
    path(
        "classes/<int:pk>/days/<str:on>/attendance/",
        views.DayAttendanceView.as_view(),
        name="day-attendance",
    ),
    path("classes/<int:pk>/days/<str:on>/log/", views.DayLogView.as_view(), name="day-log"),
    path(
        "classes/<int:pk>/days/<str:on>/log/send/",
        views.SendDayLogView.as_view(),
        name="day-log-send",
    ),
    path(
        "classes/<int:pk>/days/<str:on>/medicine/",
        views.DayMedicineView.as_view(),
        name="day-medicine",
    ),
    path("students/<int:pk>/health-notes/", views.HealthNotesView.as_view(), name="health-notes"),
    path("medicine/<int:pk>/given/", views.MedicineGivenView.as_view(), name="medicine-given"),
]
