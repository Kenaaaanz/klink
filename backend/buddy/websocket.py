import hashlib
from datetime import timedelta
from urllib.parse import parse_qs

from channels.db import database_sync_to_async
from django.utils import timezone

from .models import WebSocketTicket


@database_sync_to_async
def consume_ticket(value):
    digest = hashlib.sha256(value.encode()).hexdigest()
    ticket = WebSocketTicket.objects.select_related("user").filter(token_hash=digest).first()
    if not ticket or ticket.consumed_at or ticket.expires_at <= timezone.now():
        return None
    ticket.consumed_at = timezone.now()
    ticket.save(update_fields=["consumed_at"])
    return ticket.user


class TicketAuthMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        query = parse_qs(scope.get("query_string", b"").decode("ascii", errors="ignore"))
        ticket = query.get("ticket", [""])[0]
        scope = dict(scope)
        scope["user"] = await consume_ticket(ticket) if ticket else None
        await self.app(scope, receive, send)
