"""Where a signing provider may come from (docs/slices/1b-slice-6.md, Part B): without a configured
one nothing is signed, and no development or production configuration loads a fake."""

import os
import subprocess
import sys

import pytest
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured

from grades.tests.conftest import BOARD, HOMEROOM
from report_cards import signing

FAKE = "report_cards.tests.fake_provider.FakeProvider"
LOAD = """
import django
django.setup()
from report_cards import signing
print("LOADED", signing.provider())
"""


@pytest.mark.parametrize("debug", ["0", "1"])
def test_no_development_or_production_configuration_loads_the_fake(debug):
    """The real settings in a process of their own, as a server starts."""
    env = {
        **os.environ,
        "DJANGO_SETTINGS_MODULE": "config.settings",
        "DJANGO_DEBUG": debug,
        "SECURE_COOKIES": "true",
        "SIGNING_PROVIDER": FAKE,
    }
    run = subprocess.run(
        [sys.executable, "-c", LOAD], cwd=settings.BASE_DIR, env=env, capture_output=True, text=True
    )
    assert "LOADED" not in run.stdout
    assert run.returncode != 0
    assert "ImproperlyConfigured: SIGNING_PROVIDER" in run.stderr


def test_the_test_settings_load_the_fake_and_nothing_outside_the_two_places(settings):
    settings.SIGNING_PROVIDER = FAKE
    assert signing.provider().name == "fake"
    for path in ("report_cards.signing.Signed", "report_cards.providers_x.P", "os.getcwd"):
        settings.SIGNING_PROVIDER = path
        with pytest.raises(ImproperlyConfigured, match="SIGNING_PROVIDER"):
            signing.provider()


def endpoints(r):
    ask = {"school_class": r["7A"].pk, "step": "homeroom"}
    credential = {"credential_id": "alice-1"}
    return [
        ("get", "report-cards/to-sign/", None),
        ("post", "signing-requests/", ask),
        ("get", "signing-requests/1/", None),
        ("get", "signer-credential/", None),
        ("put", "signer-credential/", credential),
    ]


def test_without_a_provider_every_signing_endpoint_answers_no_provider(
    schools, r, principal, board_member, call, client_of
):
    assert settings.SIGNING_PROVIDER == ""
    own = [(HOMEROOM, *each) for each in endpoints(r)]
    school = [
        (principal, method, "signer-credential/school/", {"credential_id": "school-1"})
        for method in ("get", "put")
    ]
    for who, method, path, body in own + school:
        response = call(client_of(who), method, path, body)
        found = (response.status_code, response.json() if response.status_code == 409 else None)
        assert found == (409, {"status": ["no_provider"]}), (method, path)
    assert call(client_of(BOARD), "get", "signer-credential/school/").status_code == 403
