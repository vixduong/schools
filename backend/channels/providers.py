"""The services that carry a paid message (docs/slices/5-slice-3.md). No real one exists yet: an
adapter will live in `channels.adapters`, and without one nothing is sent."""

from dataclasses import dataclass
from typing import Protocol

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from django.utils.module_loading import import_string


@dataclass(frozen=True)
class Sent:
    """Accepted, and paid for. `ref` is the provider's own reference."""

    ref: str


@dataclass(frozen=True)
class Delivered:
    """It reached the phone."""


@dataclass(frozen=True)
class Refused:
    """Not delivered. `code` is a short code of the provider's or the adapter's, never its text,
    which could quote the number. `charged` when it is to be paid all the same."""

    code: str
    charged: bool = False


class ChannelProvider(Protocol):
    """Both methods are called outside any database transaction, by a task that waits for them: an
    adapter sets its own timeouts, and reads its own secrets from the environment. The number, the
    name and the secrets go in the body or the headers of a request, never in its URL or a log.

    `reference` is ours, one per message, and the adapter's idempotency key: a provider given it
    twice must send and charge once."""

    name: str

    def send(
        self, to: str, template_id: str, sender_name: str, params: dict, reference: str
    ) -> Sent | Refused:
        """Send the approved template to one number. Whatever else comes back, or is raised, counts
        as sent and paid for until `status` says otherwise: an adapter that knows nothing went out
        (no connection was made) answers `Refused`."""

    def status(self, reference: str, ref: str) -> Sent | Delivered | Refused | None:
        """What became of a message; `ref` is "" when the answer to `send` never came. None: the
        provider cannot say (yet)."""


def provider(channel: str) -> ChannelProvider | None:
    """The configured provider of a channel, or None: then nothing is sent on it. Only from the
    packages the settings module itself names, as `report_cards.signing.provider`."""
    path = settings.CHANNEL_PROVIDERS[channel]
    if not path:
        return None
    if not path.startswith(settings.CHANNEL_PROVIDER_PACKAGES):
        raise ImproperlyConfigured("CHANNEL_PROVIDERS names no class of channels.adapters")
    return import_string(path)()
