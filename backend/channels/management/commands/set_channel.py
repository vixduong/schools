"""The operator's way to connect a School's paid channel (docs/slices/5-slice-3.md): its price, its
approved template and its sender's name, as registered with the provider. The provider's secrets
are in the environment."""

from django.core.management.base import BaseCommand, CommandError

from channels.models import Channel, ChannelSetting
from tenancy.models import School
from tenancy.rls import school_scope, set_actor


class Command(BaseCommand):
    help = (
        "Set the price, template and sender's name of a School's paid channel. It starts turned "
        "off with a monthly limit of 0: the principal board changes both. A new price is for "
        "later sends only. Run with DB_ROLE=owner."
    )

    def add_arguments(self, parser):
        parser.add_argument("subdomain", help="The School's subdomain")
        parser.add_argument("channel", choices=Channel.values)
        parser.add_argument(
            "--price", required=True, type=int, help="Đồng per message; for SMS, per part"
        )
        parser.add_argument("--template-id", required=True, help="The approved template")
        parser.add_argument("--sender-name", default="", help="The registered SMS brandname")
        parser.add_argument("--operator", required=True, help="Your name, for the School's log")

    def handle(self, *args, subdomain, channel, price, template_id, operator, **options):
        sender_name = options["sender_name"]
        school = School.objects.filter(subdomain=subdomain).first()
        if school is None:
            raise CommandError(f"No School {subdomain!r}.")
        if not 1 <= price <= 10_000:
            raise CommandError("The price is from 1 to 10000 đồng.")
        if channel == Channel.SMS and not sender_name:
            raise CommandError("An SMS needs --sender-name.")
        with school_scope(school.pk):
            set_actor(f"operator:{operator}")
            ChannelSetting.objects.update_or_create(
                school=school,
                channel=channel,
                defaults={"price": price, "template_id": template_id, "sender_name": sender_name},
            )
        self.stdout.write(f"{school.name}: {channel} at {price} đồng.")
