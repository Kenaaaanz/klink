from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.core.mail import send_mail


class Command(BaseCommand):
    help = "Send a direct test email through the configured Django email backend."

    def add_arguments(self, parser):
        parser.add_argument("recipient", help="Email address that should receive the test message.")

    def handle(self, *args, **options):
        recipient = options["recipient"]
        self.stdout.write(f"Email backend: {settings.EMAIL_BACKEND}")
        if settings.EMAIL_BACKEND.endswith("console.EmailBackend"):
            self.stdout.write("Console mode prints the message locally; it does not send email.")
        try:
            sent = send_mail(
                "Klink! email delivery test",
                "This is a test message sent directly through the configured email backend.",
                settings.DEFAULT_FROM_EMAIL,
                [recipient],
                fail_silently=False,
            )
        except Exception as exc:
            raise CommandError(
                f"Email delivery failed ({type(exc).__name__}): {exc}"
            ) from exc
        if sent != 1:
            raise CommandError("The configured email backend did not accept the test message.")
        self.stdout.write(self.style.SUCCESS("The email backend accepted the test message."))
