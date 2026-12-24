from django.urls import path

from . import online_test_views, views

urlpatterns = [
    path("questions/", views.QuestionsView.as_view(), name="questions"),
    path("questions/<int:pk>/", views.QuestionView.as_view(), name="question"),
    path("questions/<int:pk>/versions/", views.VersionsView.as_view(), name="question-versions"),
    path("questions/<int:pk>/archive/", views.ArchiveView.as_view(), name="question-archive"),
    path("questions/<int:pk>/restore/", views.RestoreView.as_view(), name="question-restore"),
    path("questions/<int:pk>/copy/", views.CopyView.as_view(), name="question-copy"),
    path("chapters/", views.ChaptersView.as_view(), name="question-chapters"),
    path("subjects/", views.SubjectsView.as_view(), name="question-subjects"),
    path("tests/", online_test_views.OnlineTestsView.as_view(), name="online-tests"),
    path("tests/to-approve/", online_test_views.ToApproveView.as_view(), name="tests-to-approve"),
    path("tests/<int:pk>/", online_test_views.OneOnlineTestView.as_view(), name="online-test"),
    path("tests/<int:pk>/items/", online_test_views.ItemsView.as_view(), name="test-items"),
    path("tests/<int:pk>/classes/", online_test_views.ClassesView.as_view(), name="test-classes"),
    path("tests/<int:pk>/submit/", online_test_views.SubmitView.as_view(), name="test-submit"),
    path(
        "tests/<int:pk>/take-back/", online_test_views.TakeBackView.as_view(), name="test-take-back"
    ),
    path("tests/<int:pk>/return/", online_test_views.ReturnView.as_view(), name="test-return"),
    path("tests/<int:pk>/approve/", online_test_views.ApproveView.as_view(), name="test-approve"),
    path("tests/<int:pk>/publish/", online_test_views.PublishView.as_view(), name="test-publish"),
    path(
        "tests/<int:pk>/withdraw/", online_test_views.WithdrawView.as_view(), name="test-withdraw"
    ),
    path("tests/<int:pk>/copy/", online_test_views.CopyTestView.as_view(), name="test-copy"),
]
