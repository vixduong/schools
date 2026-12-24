from django.urls import path

from . import attempt_views, grading_views, online_test_views, views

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
    path("tests/<int:pk>/close/", online_test_views.CloseView.as_view(), name="test-close"),
    path(
        "tests/<int:pk>/attempts/",
        online_test_views.TestAttemptsView.as_view(),
        name="test-attempts",
    ),
    path(
        "tests/<int:pk>/attempts/<int:attempt>/",
        grading_views.PaperView.as_view(),
        name="test-attempt",
    ),
    path(
        "tests/<int:pk>/attempts/<int:attempt>/marks/",
        grading_views.MarksView.as_view(),
        name="test-attempt-marks",
    ),
    path("tests/<int:pk>/marking/", grading_views.MarkingView.as_view(), name="test-marking"),
    path(
        "items/<int:pk>/correct-key/",
        grading_views.CorrectKeyView.as_view(),
        name="item-correct-key",
    ),
    path(
        "tests/<int:pk>/classes/<int:school_class>/release/",
        grading_views.ReleaseView.as_view(),
        name="test-release",
    ),
    path(
        "tests/<int:pk>/classes/<int:school_class>/withdraw-release/",
        grading_views.WithdrawReleaseView.as_view(),
        name="test-withdraw-release",
    ),
    path(
        "tests/<int:pk>/classes/<int:school_class>/push/",
        grading_views.PushView.as_view(),
        name="test-push",
    ),
    path("my-tests/", attempt_views.MyTestsView.as_view(), name="my-tests"),
    path("my-tests/<int:pk>/result/", attempt_views.MyResultView.as_view(), name="my-test-result"),
    path("my-tests/<int:pk>/attempts/", attempt_views.StartView.as_view(), name="my-test-start"),
    path("my-attempts/<int:pk>/", attempt_views.AttemptView.as_view(), name="my-attempt"),
    path(
        "my-attempts/<int:pk>/answers/",
        attempt_views.AnswersView.as_view(),
        name="my-attempt-answers",
    ),
    path(
        "my-attempts/<int:pk>/submit/", attempt_views.HandInView.as_view(), name="my-attempt-submit"
    ),
]
