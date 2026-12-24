from django.urls import path

from . import views

urlpatterns = [
    path("lessons/", views.LessonsView.as_view(), name="lessons"),
    path("lessons/library/", views.LibraryView.as_view(), name="lesson-library"),
    path(
        "lessons/library/chapters/",
        views.LibraryChaptersView.as_view(),
        name="lesson-library-chapters",
    ),
    path(
        "lessons/library/<int:pk>/", views.LibraryLessonView.as_view(), name="lesson-library-lesson"
    ),
    path("lessons/<int:pk>/", views.LessonView.as_view(), name="lesson"),
    path("lessons/<int:pk>/versions/", views.LessonVersionsView.as_view(), name="lesson-versions"),
    path("lessons/<int:pk>/archive/", views.ArchiveLessonView.as_view(), name="lesson-archive"),
    path("lessons/<int:pk>/restore/", views.RestoreLessonView.as_view(), name="lesson-restore"),
    path(
        "lessons/<int:pk>/publications/",
        views.LessonPublicationsView.as_view(),
        name="lesson-publications",
    ),
    path("lessons/<int:pk>/publish/", views.PublishLessonView.as_view(), name="lesson-publish"),
    path("lessons/<int:pk>/withdraw/", views.WithdrawLessonView.as_view(), name="lesson-withdraw"),
    path("lessons/<int:pk>/share/", views.ShareLessonView.as_view(), name="lesson-share"),
    path("lessons/<int:pk>/unshare/", views.UnshareLessonView.as_view(), name="lesson-unshare"),
    path("lessons/<int:pk>/copy/", views.CopyLessonView.as_view(), name="lesson-copy"),
    path("my-lessons/", views.MyLessonsView.as_view(), name="my-lessons"),
    path("my-lessons/<int:pk>/", views.MyLessonView.as_view(), name="my-lesson"),
]
