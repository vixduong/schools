"""The only signing provider there is until the pilot School names its own. It stays in the tests:
the loader refuses it under any other settings (`test_signing_provider.py`)."""

from django.db import connection

from report_cards.signing import Failed, Signature, Signed


def signed(documents):
    return Signed([Signature(d.key, d.sha256, f"sig-{d.key}", "SECRET-cert") for d in documents])


class FakeProvider:
    """Signs at once whatever it is asked to, with the certificate of the account that was asked,
    unless a test gives another `answer`. The `provider` fixture resets it."""

    name = "fake"
    asked = []  # (credential id, documents) of each request
    answer = staticmethod(signed)  # `result`, from the documents asked for

    def request(self, credential_id, documents):
        assert not connection.in_atomic_block, "called inside a transaction"
        self.asked.append((credential_id, documents))
        return f"SECRET-ref-{len(self.asked)}"

    def result(self, credential_id, provider_ref):
        assert not connection.in_atomic_block, "called inside a transaction"
        signer, documents = self.asked[int(provider_ref.rpartition("-")[2]) - 1]
        if signer != credential_id:
            return Failed()
        return type(self).answer(documents)
