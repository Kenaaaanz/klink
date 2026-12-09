from django.core.management.base import BaseCommand

from buddy.views import expire_pins


class Command(BaseCommand):
    help = "Delete expired location pins; run periodically in production."

    def handle(self, *args, **options):
        from buddy.models import LocationPin

        before = LocationPin.objects.count()
        expire_pins()
        self.stdout.write(self.style.SUCCESS(f"Removed {before - LocationPin.objects.count()} expired pins."))
