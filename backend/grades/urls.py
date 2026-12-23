from django.urls import path

from . import conduct_views, lock_views, results_views, scheme_views, trait_views, views

urlpatterns = [
    path("gradebooks/", views.GradebooksView.as_view(), name="gradebooks"),
    path("gradebooks/mine/", views.MyGradebooksView.as_view(), name="my-gradebooks"),
    path("gradebooks/<int:pk>/", views.GradebookView.as_view(), name="gradebook"),
    path("gradebooks/<int:pk>/cells/", views.GradebookCellsView.as_view(), name="gradebook-cells"),
    path(
        "gradebooks/<int:pk>/comments/",
        views.GradebookCommentsView.as_view(),
        name="gradebook-comments",
    ),
    *(
        path(f"gradebooks/<int:pk>/{name}/", view.as_view(), name=f"gradebook-{name}")
        for name, view in (
            ("submit", views.SubmitView),
            ("withdraw", views.WithdrawView),
            ("return", views.ReturnView),
            ("approve", views.ApproveView),
            ("reopen", views.ReopenView),
        )
    ),
    path(
        "gradebooks/<int:pk>/columns/<int:column>/release/",
        views.ColumnReleaseView.as_view(),
        name="gradebook-column-release",
    ),
    path(
        "gradebooks/<int:pk>/students/<int:student>/transfer/",
        views.TransferView.as_view(),
        name="gradebook-transfer",
    ),
    path(
        "gradebooks/<int:pk>/students/<int:student>/transfer/document/",
        views.TransferDocumentView.as_view(),
        name="gradebook-transfer-document",
    ),
    path(
        "gradebooks/<int:pk>/students/<int:student>/carried/",
        views.CarriedView.as_view(),
        name="gradebook-carried",
    ),
    path(
        "gradebooks/<int:pk>/history/",
        views.GradebookHistoryView.as_view(),
        name="gradebook-history",
    ),
    path("semester-locks/", lock_views.SemesterLocksView.as_view(), name="semester-locks"),
    path("semester-locks/lock/", lock_views.LockSemesterView.as_view(), name="semester-lock"),
    path("semester-locks/unlock/", lock_views.UnlockSemesterView.as_view(), name="semester-unlock"),
    path("conduct/", conduct_views.ConductView.as_view(), name="conduct"),
    path("conduct/history/", conduct_views.ConductHistoryView.as_view(), name="conduct-history"),
    path(
        "conduct/exceptions/",
        conduct_views.ConductExceptionView.as_view(),
        name="conduct-exceptions",
    ),
    path("traits/", trait_views.TraitsView.as_view(), name="traits"),
    path("traits/history/", trait_views.TraitHistoryView.as_view(), name="traits-history"),
    path("class-results/", results_views.ClassResultsView.as_view(), name="class-results"),
    path(
        "class-results/award/",
        results_views.PrimaryAwardView.as_view(),
        name="class-results-award",
    ),
    path(
        "rating-schemes/",
        scheme_views.RatingSchemeViewSet.as_view({"get": "list", "post": "create"}),
        name="rating-schemes",
    ),
    path(
        "rating-schemes/<int:pk>/",
        scheme_views.RatingSchemeViewSet.as_view({"patch": "partial_update"}),
        name="rating-scheme",
    ),
]
