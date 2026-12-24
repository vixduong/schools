"""The only provider of paid messages there is until the School names its own. It stays in the
tests: the loader refuses it under any other settings (`test_channel_provider.py`)."""

from django.db import connection

from channels.providers import Sent


class FakeProvider:
    """Accepts whatever it is given unless a test gives another `answer` or `becomes`. The
    `provider` fixture resets it."""

    name = "fake"
    sent = []  # the arguments of each `send`
    asked = []  # (reference, ref) of each `status`

    @staticmethod
    def answer(call):
        return Sent(f"SECRET-ref-{call['reference']}")

    @staticmethod
    def becomes(reference, ref):
        return None

    def send(self, to, template_id, sender_name, params, reference):
        assert not connection.in_atomic_block, "called inside a transaction"
        call = {
            "to": to,
            "template_id": template_id,
            "sender_name": sender_name,
            "params": params,
            "reference": reference,
        }
        self.sent.append(call)
        return type(self).answer(call)

    def status(self, reference, ref):
        assert not connection.in_atomic_block, "called inside a transaction"
        self.asked.append((reference, ref))
        return type(self).becomes(reference, ref)
