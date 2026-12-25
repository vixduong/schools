import os
from pathlib import Path

from .cookies import parse_secure_cookies
from .env import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR.parent / ".env")

SECRET_KEY = os.environ["DJANGO_SECRET_KEY"]
DEBUG = os.environ.get("DJANGO_DEBUG") == "1"

# Schools live at <subdomain>.<BASE_DOMAIN>. TenantMiddleware is the host gate (404 for any
# host that is not a known School), so Django's own host check is left open.
BASE_DOMAIN = os.environ["BASE_DOMAIN"].lower()
ALLOWED_HOSTS = ["*"]

INSTALLED_APPS = [
    "django.contrib.contenttypes",
    # Required by sessions/DRF. Its group and permission tables stay unused and ungranted.
    "django.contrib.auth",
    "django.contrib.sessions",
    "rest_framework",
    "drf_spectacular",
    "tenancy",
    "accounts",
    "schools",
    "permissions",
    "audit",
    "timetable",
    "grades",
    "report_cards",
    "notices",
    "portal",
    "content",
    "online_tests",
    "lessons",
    "exports",
    "activities",
    "channels",
    "preschool",
    "django_tasks",
    "django_tasks_db",
]

MIDDLEWARE = [
    # Outermost: one JSON line per request (config/observability.py).
    "config.observability.RequestLogMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.common.CommonMiddleware",
    # Before the School's transaction: each count commits at once (accounts/ratelimit.py).
    "accounts.ratelimit.SignInRateLimitMiddleware",
    # Tenant first: sessions are read and saved inside the School's transaction.
    "tenancy.middleware.TenantMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    # Right after it: Django's request.user must not outlive a School mismatch.
    "accounts.middleware.SchoolBoundUserMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
]

AUTH_USER_MODEL = "accounts.Account"
# Applied when activation creates an Account (the only place a password is chosen today).
AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},  # 8
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
]

# Cookies (ADR 0003). Host-only: no Domain, and the __Host- prefix makes browsers enforce it.
# The prefix needs Secure, so plain-http local dev sets SECURE_COOKIES=false (see .env.example);
# that is refused unless DJANGO_DEBUG=1.
SECURE_COOKIES = parse_secure_cookies(os.environ.get("SECURE_COOKIES"), DEBUG)
_cookie_prefix = "__Host-" if SECURE_COOKIES else ""
SESSION_COOKIE_NAME = f"{_cookie_prefix}sessionid"
CSRF_COOKIE_NAME = f"{_cookie_prefix}csrftoken"
SESSION_COOKIE_SECURE = CSRF_COOKIE_SECURE = SECURE_COOKIES

# Behind Cloudflare (docs/slices/slice-9.md). TRUST_PROXY_HTTPS: the proxy sets X-Forwarded-Proto
# and strips a client's copy. CLIENT_IP_HEADER: the header holding the real client address
# ("HTTP_CF_CONNECTING_IP"), only where the proxy overwrites it; empty uses REMOTE_ADDR.
if os.environ.get("TRUST_PROXY_HTTPS", "").lower() in {"1", "true"}:
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
CLIENT_IP_HEADER = os.environ.get("CLIENT_IP_HEADER", "")
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SAMESITE = CSRF_COOKIE_SAMESITE = "Lax"

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"

# Two roles (ADR 0001): "owner" runs migrations, "app" serves requests and cannot bypass RLS.
# DB_ROLE picks which credentials this process uses; requests must run as "app".
APP_DB_USER = os.environ["DB_APP_USER"]
APP_DB_PASSWORD = os.environ["DB_APP_PASSWORD"]
OWNER_DB_USER = os.environ["DB_OWNER_USER"]
OWNER_DB_PASSWORD = os.environ["DB_OWNER_PASSWORD"]
_owner = os.environ.get("DB_ROLE", "app") == "owner"

# Uploaded files (transfer documents, docs/slices/1a-slice-6.md): the file system in development,
# an S3-compatible bucket (Cloudflare R2, ADR 0004) when R2_BUCKET is set. A file is served only
# through a view that checks the permission, never by URL: the bucket is private.
MEDIA_ROOT = os.environ.get("MEDIA_ROOT", str(BASE_DIR / "media"))
if os.environ.get("R2_BUCKET"):
    _files = {
        "BACKEND": "storages.backends.s3.S3Storage",
        "OPTIONS": {
            "bucket_name": os.environ["R2_BUCKET"],
            "endpoint_url": os.environ["R2_ENDPOINT_URL"],
            "access_key": os.environ["R2_ACCESS_KEY_ID"],
            "secret_key": os.environ["R2_SECRET_ACCESS_KEY"],
            "default_acl": None,
            "querystring_auth": True,
            "file_overwrite": False,
        },
    }
else:
    _files = {"BACKEND": "django.core.files.storage.FileSystemStorage"}
STORAGES = {
    "default": _files,
    "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
}

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": os.environ["DB_NAME"],
        "HOST": os.environ["DB_HOST"],
        "PORT": os.environ["DB_PORT"],
        "USER": OWNER_DB_USER if _owner else APP_DB_USER,
        "PASSWORD": OWNER_DB_PASSWORD if _owner else APP_DB_PASSWORD,
        # TenantMiddleware owns the outer transaction and sets the School GUC there.
        # ATOMIC_REQUESTS adds a savepoint around the view: an exception, or DRF's
        # set_rollback() on an error response, undoes the view's writes while the GUC survives.
        "ATOMIC_REQUESTS": True,
        "CONN_MAX_AGE": 60,
        "CONN_HEALTH_CHECKS": True,
    }
}

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": ["accounts.authentication.SchoolSessionAuthentication"],
    "DEFAULT_PERMISSION_CLASSES": ["accounts.permissions.HasMembership"],
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
}

SPECTACULAR_SETTINGS = {
    "TITLE": "School Platform API",
    "VERSION": "0.0.0",
    "SERVE_INCLUDE_SCHEMA": False,
    # Several models share the field names `status` and `kind`; give each choice set one name.
    "ENUM_NAME_OVERRIDES": {
        "LevelKindEnum": "schools.models.Level.Kind",
        "StudentStatusEnum": "schools.models.Student.Status",
        "RoleAssignmentStatusEnum": "accounts.models.RoleAssignment.Status",
        "InvitationKindEnum": "accounts.models.Invitation.Kind",
        "ImportBatchKindEnum": "schools.models.ImportBatch.Kind",
        "AttendanceStatusEnum": "timetable.models.AttendanceMark.Status",
        "DayAttendanceStatusEnum": "preschool.models.DayAttendance.Status",
        "HealthConditionKindEnum": "preschool.models.HealthCondition.Kind",
        "MedicineRequestStatusEnum": "preschool.models.MedicineRequest.Status",
        # A mark's, a daily log's and a stage assessment's.
        "DayMarkErrorCodeEnum": ["changed_meanwhile"],
        "ObservationDomainEnum": "preschool.models.Domain",
        "StageKindEnum": "preschool.models.Stage.Kind",
        "StageMarkEnum": "preschool.models.StageAssessment.Mark",
        "StageReleaseActionEnum": "preschool.models.StageRelease.Action",
        "GradebookStatusEnum": "grades.models.Gradebook.Status",
        "GradebookStepActionEnum": "grades.models.GradebookStep.Action",
        "SemesterLockActionEnum": "grades.models.SemesterLockStep.Action",
        "ConductLevelEnum": "grades.models.ConductLevel",
        "TraitActionEnum": "grades.serializers.TRAIT_ACTIONS",
        # The conduct sheet's and the class results' year conduct share these two.
        "ConductYearStateEnum": "grades.serializers.CONDUCT_STATES",
        "ConductYearReasonEnum": "grades.serializers.CONDUCT_REASONS",
        "LearningRatingStateEnum": "grades.serializers.LEARNING_STATES",
        "LearningRatingReasonEnum": "grades.serializers.LEARNING_REASONS",
        # A secondary class's results keep their names beside a Primary class's.
        "FormEnum": "grades.serializers.FORMS",
        "ChildFormEnum": "portal.serializers.CHILD_FORMS",
        "MealEnum": "preschool.models.DayLog.Meal",
        "MenuMealEnum": "preschool.models.Menu.Meal",
        "CauseEnum": "grades.serializers.RESULT_CAUSES",
        "PromotionResultEnum": "grades.serializers.PROMOTION_RESULTS",
        # The Primary results keep their names beside a Primary card's.
        "PrimaryClassResultsFormEnum": ["primary"],
        "PrimaryYearAwardEnum": ["excellent", "outstanding", "unavailable"],
        "AwardEnum": "grades.serializers.AWARDS",
        "AchievementLevelEnum": "grades.serializers.ACHIEVEMENT_LEVELS",
        # A score's result keeps its name beside a promotion's.
        "ResultEnum": "grades.models.ScoreEntry.Result",
        # An average's `state` keeps its name beside the semester lock's.
        "StateEnum": "grades.serializers.AVERAGE_STATES",
        "SemesterSubjectStateEnum": "grades.models.SemesterSubjectState",
        # A carried result has the column kinds plus `previous_semester_average`.
        "ColumnKindEnum": "grades.models.GradebookColumn.Kind",
        "CarriedKindEnum": "grades.models.CarriedResult.Kind",
        "ReportCardStatusEnum": "report_cards.models.ReportCard.Status",
        "CardEventKindEnum": "report_cards.models.CardEvent.Kind",
        "ReportCardActionEnum": "report_cards.serializers.CARD_ACTIONS",
        "SignatureStepEnum": "report_cards.models.SignatureStep",
        "SigningRequestStatusEnum": "report_cards.models.SigningRequest.Status",
        "QuestionKindEnum": "online_tests.models.QuestionVersion.Kind",
        "OnlineTestKindEnum": "online_tests.models.OnlineTest.Kind",
        "OnlineTestStatusEnum": "online_tests.models.OnlineTest.Status",
        "AttemptStatusEnum": "online_tests.models.Attempt.Status",
        "StudentTestStateEnum": "online_tests.serializers.STUDENT_TEST_STATES",
        "StudentAttemptStateEnum": "online_tests.serializers.STUDENT_ATTEMPT_STATES",
        "ActivityMarkStatusEnum": "activities.models.ActivityMark.Status",
        "ActivityStatusEnum": "activities.models.Activity.Status",
        "RegistrationStatusEnum": "activities.models.Registration.Status",
        "ChannelSendStatusEnum": "channels.models.ChannelSend.Status",
        "FormatEnum": "content.files.FORMATS",  # of a molecule, as it was before exports
        "ExportKindEnum": "exports.models.Export.Kind",
        "ExportFormatEnum": "exports.models.Export.Format",
        "ExportStatusEnum": "exports.models.Export.Status",
    },
}

# Background work (docs/tech-stack.md "Async work"): the queue is a table, run by
# `manage.py db_worker` as the app role (DB_ROLE=app, a deploy process; backend/README.md). The
# builds of exports are long and have a worker of their own: `db_worker --queue-name exports`.
TASKS = {
    "default": {
        "BACKEND": "django_tasks_db.DatabaseBackend",
        "QUEUES": ["default", "exports"],
    }
}

# Remote signing of report cards (report_cards/signing.py): the dotted path of the provider's class.
# Unset, nothing can be signed.
SIGNING_PROVIDER = os.environ.get("SIGNING_PROVIDER", "")
# Where that class may live. Never from the environment: only test_settings adds the tests' fake.
SIGNING_PROVIDER_PACKAGES = ("report_cards.providers.",)

# Paid channels (channels/providers.py): per channel the dotted path of its provider's class. Unset,
# nothing is sent on it. The packages are as SIGNING_PROVIDER_PACKAGES.
CHANNEL_PROVIDERS = {
    "zalo": os.environ.get("CHANNEL_PROVIDER_ZALO", ""),
    "sms": os.environ.get("CHANNEL_PROVIDER_SMS", ""),
}
CHANNEL_PROVIDER_PACKAGES = ("channels.adapters.",)

# Word files (exports/word.py): the pandoc program, run apart (docs/phase-4.md L4). Unset or
# missing, asking for one answers 409 `no_word_export`.
PANDOC_PATH = os.environ.get("PANDOC_PATH", "")

# Email (notices): the provider is a deploy setting. Development prints to the console; Django's
# test runner forces the in-memory backend whatever EMAIL_BACKEND says.
EMAIL_BACKEND = os.environ.get("EMAIL_BACKEND", "django.core.mail.backends.console.EmailBackend")
EMAIL_HOST = os.environ.get("EMAIL_HOST", "localhost")
EMAIL_PORT = int(os.environ.get("EMAIL_PORT", "25"))
EMAIL_HOST_USER = os.environ.get("EMAIL_HOST_USER", "")
EMAIL_HOST_PASSWORD = os.environ.get("EMAIL_HOST_PASSWORD", "")
EMAIL_USE_TLS = os.environ.get("EMAIL_USE_TLS") == "1"
DEFAULT_FROM_EMAIL = os.environ.get("DEFAULT_FROM_EMAIL", "no-reply@localhost")

USE_TZ = True
TIME_ZONE = "Asia/Ho_Chi_Minh"

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {"json": {"()": "config.observability.JsonFormatter"}},
    "handlers": {"stdout": {"class": "logging.StreamHandler", "formatter": "json"}},
    "root": {"handlers": ["stdout"], "level": "INFO"},
    "loggers": {
        "django.server": {"handlers": [], "propagate": False},  # our line replaces it
        # A PDF's making logs every step, and which glyphs its text has (report_cards/pdf.py).
        "weasyprint": {"level": "WARNING"},
        "fontTools": {"level": "WARNING"},
    },
}
