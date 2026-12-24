from rest_framework import serializers

from notices.models import Notice

from .models import Channel, ChannelSend, Message

MAX_LIMIT = 1_000_000_000  # đồng


class ChannelSettingSerializer(serializers.Serializer):
    """A channel of the School. `connected`: the platform has a provider for it and the operator
    has entered the School's price; without that nothing can be sent. Amounts are in đồng, `used`
    and `remaining` of this month's limit."""

    channel = serializers.ChoiceField(Channel.choices)
    connected = serializers.BooleanField()
    enabled = serializers.BooleanField()
    price = serializers.IntegerField(allow_null=True)
    monthly_limit = serializers.IntegerField()
    template_id = serializers.CharField()
    sender_name = serializers.CharField()
    used = serializers.IntegerField()
    remaining = serializers.IntegerField()


class ChangeChannelSerializer(serializers.Serializer):
    """`PATCH channels/<channel>/`: what is given changes. `shown_limit` is the monthly limit as it
    was shown: asked for with a new one, compared whenever it is given."""

    enabled = serializers.BooleanField(required=False)
    monthly_limit = serializers.IntegerField(required=False, min_value=0, max_value=MAX_LIMIT)
    shown_limit = serializers.IntegerField(required=False, min_value=0)

    def validate(self, attrs):
        if "monthly_limit" in attrs and "shown_limit" not in attrs:
            raise serializers.ValidationError({"shown_limit": ["required"]})
        return attrs


class MessageCountsSerializer(serializers.Serializer):
    """A send's messages by what became of them."""

    queued = serializers.IntegerField()
    sending = serializers.IntegerField()
    sent = serializers.IntegerField()
    delivered = serializers.IntegerField()
    failed = serializers.IntegerField()
    skipped = serializers.IntegerField()


class ChannelSendSerializer(serializers.ModelSerializer):
    """A send as `channel_sends()` reads it: how many and what they cost, never to whom, nor what
    the notice says. `cost` is what is to be paid as far as is known."""

    audience = serializers.ChoiceField(Notice.Audience.choices, source="notice.audience")
    class_name = serializers.SerializerMethodField()
    asked_by_name = serializers.CharField(source="asked_by.account.display_name")
    cost = serializers.IntegerField()
    messages = serializers.SerializerMethodField()

    class Meta:
        model = ChannelSend
        fields = [
            "id",
            "notice",
            "audience",
            "class_name",
            "channel",
            "asked_by_name",
            "status",
            "created_at",
            "recipients",
            "estimated_cost",
            "cost",
            "messages",
        ]
        read_only_fields = fields

    def get_class_name(self, send) -> str | None:
        klass = send.notice.school_class
        return klass and klass.name

    def get_messages(self, send) -> MessageCountsSerializer:
        return {status: getattr(send, status) for status in Message.Status.values}


class NoticeChannelSerializer(serializers.Serializer):
    """What sending a notice on one channel would take now. Of the Guardians it reached:
    `recipients` will get it, `without_number` have no phone number, `not_agreed` have one and have
    not agreed to the channel. `send` is the latest send of the notice there."""

    channel = serializers.ChoiceField(Channel.choices)
    connected = serializers.BooleanField()
    enabled = serializers.BooleanField()
    price = serializers.IntegerField(allow_null=True)
    recipients = serializers.IntegerField()
    without_number = serializers.IntegerField()
    not_agreed = serializers.IntegerField()
    estimated_cost = serializers.IntegerField()
    remaining = serializers.IntegerField()
    send = ChannelSendSerializer(allow_null=True)


class SendOnChannelSerializer(serializers.Serializer):
    """`POST notices/<id>/channels/<channel>/`: the estimate the sender was shown."""

    estimated_cost = serializers.IntegerField(min_value=0)
    recipients = serializers.IntegerField(min_value=0)


class ChannelRefusedSerializer(serializers.Serializer):
    """400 or 409. `status`: `no_provider` (409), `off`, `already_sent`; `estimated_cost`,
    `recipients` and `monthly_limit`: `changed` since it was shown; `recipients` also `none`;
    `constraint`: a rule of the database."""

    status = serializers.ListField(child=serializers.CharField(), required=False)
    estimated_cost = serializers.ListField(child=serializers.CharField(), required=False)
    recipients = serializers.ListField(child=serializers.CharField(), required=False)
    monthly_limit = serializers.ListField(child=serializers.CharField(), required=False)
    constraint = serializers.ListField(child=serializers.CharField(), required=False)


class ChannelConsentSerializer(serializers.Serializer):
    """Whether this member agreed to messages on a channel."""

    channel = serializers.ChoiceField(Channel.choices)
    connected = serializers.BooleanField()
    given = serializers.BooleanField()


class GiveChannelConsentSerializer(serializers.Serializer):
    given = serializers.BooleanField()
