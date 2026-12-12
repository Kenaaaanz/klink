import smtplib

from celery import shared_task
from django.conf import settings
from django.core.mail import send_mail
from django.db import transaction


@shared_task(
    autoretry_for=(OSError, smtplib.SMTPException),
    retry_backoff=True,
    retry_jitter=True,
    max_retries=5,
)
def send_transactional_email(email: str, subject: str, message: str) -> int:
    return send_mail(
        subject,
        message,
        settings.DEFAULT_FROM_EMAIL,
        [email],
        fail_silently=False,
    )


def queue_transactional_email(
    email: str,
    subject: str,
    message: str,
    expires: int = 86_400,
) -> None:
    transaction.on_commit(
        lambda: send_transactional_email.apply_async(
            args=(email, subject, message),
            expires=expires,
            retry=False,
        )
    )
