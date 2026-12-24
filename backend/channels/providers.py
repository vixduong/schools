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


@dataclass(frozen=True)
class NotNow:
    """Not accepted and not paid for, and the provider will take it later (too many at once, a
    pause of its service). The message waits for the send's next turn, with the same reference."""


class ChannelProvider(Protocol):
    """Both methods are called outside any database transaction, by a task that waits for them: an
    adapter sets its own timeouts, and reads its own secrets from the environment. The number, the
    name and the secrets go in the body or the headers of a request, never in its URL or a log.

    `reference` is ours, one per message, and the adapter's idempotency key: a provider given it
    twice must send and charge once."""

    name: str

    def send(
        self, to: str, template_id: str, sender_name: str, params: dict, reference: str
    ) -> Sent | Refused | NotNow:
        """Send the approved template to one number. Whatever else comes back, or is raised, counts
        as sent and paid for until `status` says otherwise. An adapter that knows nothing went out
        (no connection was made) answers `NotNow`, or `Refused` when it never will; in doubt,
        neither."""

    def status(self, reference: str, ref: str) -> Sent | Delivered | Refused | None:
        """What became of a message; `ref` is "" when the answer to `send` never came. None: the
        provider cannot say (yet)."""


def is_configured(channel: str) -> bool:
    """Whether the deploy names a provider for the channel. It is not built here: one that cannot
    be is the worker's fault to report, and keeps nobody from taking a consent back."""
    return bool(settings.CHANNEL_PROVIDERS[channel])


def provider(channel: str) -> ChannelProvider | None:
    """The configured provider of a channel, or None: then nothing is sent on it. Only from the
    packages the settings module itself names, as `report_cards.signing.provider`."""
    if not is_configured(channel):
        return None
    path = settings.CHANNEL_PROVIDERS[channel]
    if not path.startswith(settings.CHANNEL_PROVIDER_PACKAGES):
        raise ImproperlyConfigured("CHANNEL_PROVIDERS names no class of channels.adapters")
    return import_string(path)()
