"""Where a provider of paid messages may come from: none is configured unless the deploy names one,
and no development or production configuration loads the tests' fake."""

import os
import subprocess
import sys

import pytest
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured

from channels import providers

from .conftest import FAKE

LOAD = """
import django
django.setup()
from channels import providers
print("LOADED", providers.provider("sms"))
"""


@pytest.mark.parametrize("debug", ["0", "1"])
def test_no_development_or_production_configuration_loads_the_fake(debug):
    """The real settings in a process of their own, as a server starts."""
    env = {
        **os.environ,
        "DJANGO_SETTINGS_MODULE": "config.settings",
        "DJANGO_DEBUG": debug,
        "SECURE_COOKIES": "true",
        "CHANNEL_PROVIDER_SMS": FAKE,
    }
    run = subprocess.run(
        [sys.executable, "-c", LOAD], cwd=settings.BASE_DIR, env=env, capture_output=True, text=True
    )
    assert "LOADED" not in run.stdout
    assert run.returncode != 0
    assert "ImproperlyConfigured: CHANNEL_PROVIDERS" in run.stderr


def test_the_test_settings_load_the_fake_and_nothing_outside_the_two_places(settings):
    assert providers.provider("sms") is None
    settings.CHANNEL_PROVIDERS = {"zalo": "", "sms": FAKE}
    assert providers.provider("sms").name == "fake"
    assert providers.provider("zalo") is None
    for path in ("channels.providers.Sent", "channels.adapters_x.P", "os.getcwd"):
        settings.CHANNEL_PROVIDERS = {"sms": path}
        with pytest.raises(ImproperlyConfigured, match="CHANNEL_PROVIDERS"):
            providers.provider("sms")
