from django.urls import path

from . import views

urlpatterns = [
    path("questions/", views.QuestionsView.as_view(), name="questions"),
    path("questions/<int:pk>/", views.QuestionView.as_view(), name="question"),
    path("questions/<int:pk>/versions/", views.VersionsView.as_view(), name="question-versions"),
    path("questions/<int:pk>/archive/", views.ArchiveView.as_view(), name="question-archive"),
    path("questions/<int:pk>/restore/", views.RestoreView.as_view(), name="question-restore"),
    path("questions/<int:pk>/copy/", views.CopyView.as_view(), name="question-copy"),
    path("chapters/", views.ChaptersView.as_view(), name="question-chapters"),
]
