from django.urls import path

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
]
