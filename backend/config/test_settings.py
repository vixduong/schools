from .settings import *  # noqa: F403

# pytest-django creates and migrates the test database, which needs the owner role.
# Isolation tests switch to the app role explicitly (see tenancy/tests/conftest.py).
DATABASES["default"]["USER"] = OWNER_DB_USER  # noqa: F405
DATABASES["default"]["PASSWORD"] = OWNER_DB_PASSWORD  # noqa: F405

# A test makes and signs in several Accounts, and the real hasher is slow on purpose: 36 896 hashes
# were 64% of the run on CI. The smoke run activates an Account with the real one.
PASSWORD_HASHERS = ["django.contrib.auth.hashers.MD5PasswordHasher"]

# The tests' signing provider: no other settings module may load it (report_cards/signing.py).
SIGNING_PROVIDER = ""
SIGNING_PROVIDER_PACKAGES += ("report_cards.tests.",)  # noqa: F405
# And the tests' provider of paid messages (channels/providers.py).
CHANNEL_PROVIDERS = {"zalo": "", "sms": ""}
CHANNEL_PROVIDER_PACKAGES += ("channels.tests.",)  # noqa: F405
