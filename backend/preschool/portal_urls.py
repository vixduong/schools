from django.urls import path

from . import health_portal_views as health
from . import menu_views as menu
from . import observation_portal_views as observation
from . import pickup_portal_views as pickup
from . import portal_views as views

urlpatterns = [
    path("children/<int:pk>/days/", views.ChildDaysView.as_view(), name="portal-child-days"),
    path(
        "children/<int:pk>/medicine/",
        views.ChildMedicineView.as_view(),
        name="portal-child-medicine",
    ),
    path(
        "children/<int:pk>/medicine/<int:medicine>/withdraw/",
        views.WithdrawMedicineView.as_view(),
        name="portal-child-medicine-withdraw",
    ),
    path(
        "children/<int:pk>/health/",
        health.ChildHealthRecordView.as_view(),
        name="portal-child-health",
    ),
    path(
        "children/<int:pk>/conditions/",
        health.ProposeConditionView.as_view(),
        name="portal-child-conditions",
    ),
    path(
        "children/<int:pk>/collectors/",
        pickup.ChildCollectorsView.as_view(),
        name="portal-child-collectors",
    ),
    path(
        "children/<int:pk>/collectors/<int:collector>/end/",
        pickup.ChildEndCollectorView.as_view(),
        name="portal-child-collector-end",
    ),
    path(
        "children/<int:pk>/collectors/<int:collector>/photo/",
        pickup.ChildCollectorPhotoView.as_view(),
        name="portal-child-collector-photo",
    ),
    path(
        "children/<int:pk>/day-permissions/",
        pickup.ChildDayPermissionsView.as_view(),
        name="portal-child-day-permissions",
    ),
    path(
        "children/<int:pk>/day-permissions/<int:permission>/withdraw/",
        pickup.WithdrawDayPermissionView.as_view(),
        name="portal-child-day-permission-withdraw",
    ),
    path(
        "children/<int:pk>/handovers/",
        pickup.ChildHandOversView.as_view(),
        name="portal-child-handovers",
    ),
    path(
        "children/<int:pk>/observations/",
        observation.ChildObservationsView.as_view(),
        name="portal-child-observations",
    ),
    path(
        "children/<int:pk>/attendance/",
        observation.ChildAttendanceView.as_view(),
        name="portal-child-attendance",
    ),
    path("children/<int:pk>/menu/", menu.ChildMenuView.as_view(), name="portal-child-menu"),
]
