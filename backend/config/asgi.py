import os
from channels.routing import ProtocolTypeRouter, URLRouter
from django.core.asgi import get_asgi_application

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
django_application = get_asgi_application()

from buddy.routing import websocket_urlpatterns
from buddy.websocket import TicketAuthMiddleware

application = ProtocolTypeRouter({
    "http": django_application,
    "websocket": TicketAuthMiddleware(URLRouter(websocket_urlpatterns)),
})
