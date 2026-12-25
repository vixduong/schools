from django.urls import path

from . import health_views as health
from . import menu_views as menu
from . import observation_views as observation
from . import pickup_views as pickup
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
    path("students/<int:pk>/health/", health.HealthRecordView.as_view(), name="health-record"),
    path(
        "students/<int:pk>/conditions/",
        health.HealthConditionsView.as_view(),
        name="health-conditions",
    ),
    path(
        "conditions/<int:pk>/accept/",
        health.AcceptConditionView.as_view(),
        name="health-condition-accept",
    ),
    path(
        "conditions/<int:pk>/end/", health.EndConditionView.as_view(), name="health-condition-end"
    ),
    path("students/<int:pk>/growth/", health.ChildGrowthView.as_view(), name="growth"),
    path("classes/<int:pk>/growth/", health.ClassGrowthView.as_view(), name="class-growth"),
    path("classes/<int:pk>/days/<str:on>/pickup/", pickup.PickupView.as_view(), name="pickup"),
    path("students/<int:pk>/collectors/", pickup.StaffCollectorsView.as_view(), name="collectors"),
    path("collectors/<int:pk>/end/", pickup.StaffEndCollectorView.as_view(), name="collector-end"),
    path(
        "collectors/<int:pk>/photo/",
        pickup.StaffCollectorPhotoView.as_view(),
        name="collector-photo",
    ),
    path("students/<int:pk>/pickup-bars/", pickup.PickupBarsView.as_view(), name="pickup-bars"),
    path("pickup-bars/<int:pk>/end/", pickup.EndPickupBarView.as_view(), name="pickup-bar-end"),
    path(
        "pickup-bars/<int:pk>/document/",
        pickup.PickupBarDocumentView.as_view(),
        name="pickup-bar-document",
    ),
    path("menu/", menu.MenuView.as_view(), name="preschool-menu"),
    path("settings/", observation.PreschoolSettingView.as_view(), name="preschool-settings"),
    path(
        "students/<int:pk>/observations/",
        observation.StudentObservationsView.as_view(),
        name="student-observations",
    ),
    path("observations/<int:pk>/", observation.ObservationView.as_view(), name="observation"),
    path(
        "classes/<int:pk>/observations/",
        observation.ClassObservationsView.as_view(),
        name="class-observations",
    ),
    path("classes/<int:pk>/stages/", observation.ClassStagesView.as_view(), name="class-stages"),
    path("stages/<int:pk>/", observation.ChangeStageView.as_view(), name="stage"),
    path(
        "stages/<int:pk>/assessments/",
        observation.StageAssessmentsView.as_view(),
        name="stage-assessments",
    ),
    path("stages/<int:pk>/release/", observation.ReleaseStageView.as_view(), name="stage-release"),
    path(
        "stages/<int:pk>/withdraw/", observation.WithdrawStageView.as_view(), name="stage-withdraw"
    ),
]
