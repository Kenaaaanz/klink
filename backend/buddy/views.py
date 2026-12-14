import math
import hashlib
import secrets
import time
import uuid
from datetime import timedelta

from django.conf import settings
from django.contrib.auth import authenticate
from django.db import connection, models, transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import permissions, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.authtoken.models import Token
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.tokens import RefreshToken

from .models import (
    DiscoveryBlock,
    DiscoveryMatch,
    DiscoverySwipe,
    ChatMessage,
    Conversation,
    ConversationParticipant,
    EngagementEvent,
    EventCalendarEntry,
    Event,
    Establishment,
    Favorite,
    Friendship,
    LocationPin,
    NightOutPhoto,
    Outing,
    SafetyAlert,
    SafetyCheckIn,
    User,
    UserPhoto,
    Venue,
    VerificationCode,
    VoucherClaim,
    WebSocketTicket,
)
from .tasks import queue_transactional_email
from .serializers import (
    LocationPinSerializer,
    OutingSerializer,
    RegisterSerializer,
    EstablishmentVenueSerializer,
    EstablishmentProfileSerializer,
    EventSerializer,
    SafetyAlertSerializer,
    UserProfileSerializer,
    LEGAL_DOCUMENT_VERSION,
    VenueSerializer,
)


def notify_app(event):
    from asgiref.sync import async_to_sync
    from channels.layers import get_channel_layer

    channel_layer = get_channel_layer()
    if channel_layer is not None:
        transaction.on_commit(
            lambda: async_to_sync(channel_layer.group_send)(
                "app_updates",
                {"type": "app.event", "event": event, "data": {}},
            )
        )


def notify_user(user_id, event, data=None):
    from asgiref.sync import async_to_sync
    from channels.layers import get_channel_layer

    channel_layer = get_channel_layer()
    if channel_layer is not None:
        transaction.on_commit(
            lambda: async_to_sync(channel_layer.group_send)(
                f"user_{user_id}",
                {"type": "app.event", "event": event, "data": data or {}},
            )
        )


def user_account_required(request):
    if request.user.account_type != "user":
        raise ValidationError({"account": "This feature is only available to personal accounts."})


def establishment_account_required(request):
    if request.user.account_type != "establishment":
        raise ValidationError({"account": "Sign in with an establishment account to use this feature."})
    try:
        return request.user.establishment
    except Establishment.DoesNotExist as exc:
        raise ValidationError({"account": "This account has no establishment profile."}) from exc


def favorite_target(kind, target_id, public=True):
    if kind == "venue":
        filters = {"pk": target_id}
        if public:
            filters["is_active"] = True
        target = get_object_or_404(Venue, **filters)
        return {"venue": target}
    if kind == "event":
        filters = {"pk": target_id}
        if public:
            filters.update(
                approval_status="approved",
                ends_at__gt=timezone.now(),
                venue__is_active=True,
            )
        target = get_object_or_404(Event, **filters)
        return {"event": target}
    if kind in {"artist", "organizer"}:
        filters = {
            "pk": target_id,
            "establishment_type": "artist" if kind == "artist" else "event",
        }
        if kind == "organizer":
            filters.pop("establishment_type")
            filters["establishment_type__in"] = ["event", "concert"]
        if public:
            filters["verification_status"] = "verified"
        target = get_object_or_404(Establishment, **filters)
        return {"establishment": target}
    raise ValidationError({"kind": "Choose venue, event, artist, or organizer."})


def favorite_item(favorite):
    if favorite.venue_id:
        venue = favorite.venue
        return {
            "kind": "venue",
            "id": venue.pk,
            "name": venue.name,
            "subtitle": " · ".join(filter(None, [venue.kind, venue.neighborhood])),
            "image_url": venue.image_url or (venue.establishment.logo_url if venue.establishment_id else ""),
            "fan_count": venue.favorites.count(),
            "is_favorited": True,
            "social_links": venue.establishment.social_links if venue.establishment_id else {},
        }
    if favorite.event_id:
        event = favorite.event
        return {
            "kind": "event",
            "id": event.pk,
            "name": event.title,
            "subtitle": f"{event.venue.name} · {timezone.localtime(event.starts_at).strftime('%b %d, %I:%M %p')}",
            "image_url": event.poster_url,
            "fan_count": event.favorites.count(),
            "is_favorited": True,
            "starts_at": event.starts_at,
            "ticket_url": event.ticket_url,
            "social_links": event.establishment.social_links,
        }
    establishment = favorite.establishment
    return {
        "kind": "artist" if establishment.establishment_type == "artist" else "organizer",
        "id": establishment.pk,
        "name": establishment.business_name,
        "subtitle": establishment.get_establishment_type_display(),
        "image_url": establishment.logo_url,
        "fan_count": establishment.favorites.count(),
        "is_favorited": True,
        "social_links": establishment.social_links,
    }


def record_engagement(user, event_type, event=None, venue=None):
    if event_type == "map_view" and EngagementEvent.objects.filter(
        user=user,
        event_type=event_type,
        created_at__gte=timezone.now() - timedelta(minutes=5),
    ).exists():
        return
    EngagementEvent.objects.create(
        user=user,
        event_type=event_type,
        event=event,
        venue=venue,
    )


def expire_pins():
    expired_users = list(
        LocationPin.objects.filter(expires_at__lte=timezone.now()).values_list("user_id", flat=True)
    )
    LocationPin.objects.filter(user_id__in=expired_users).delete()
    if expired_users:
        User.objects.filter(pk__in=expired_users, open_to_meet=True).update(open_to_meet=False)
        notify_app("activity_updated")


def mutual_friend_ids(user):
    outgoing = Friendship.objects.filter(from_user=user, accepted=True).values_list("to_user_id", flat=True)
    incoming = Friendship.objects.filter(to_user=user, accepted=True).values_list("from_user_id", flat=True)
    return set(outgoing) & set(incoming)


def is_discovery_match(first_user, second_user):
    first_id, second_id = sorted([first_user.pk, second_user.pk])
    return DiscoveryMatch.objects.filter(user_one_id=first_id, user_two_id=second_id).exists()


def has_block_between(first_user, second_user):
    return DiscoveryBlock.objects.filter(
        models.Q(blocker=first_user, blocked=second_user)
        | models.Q(blocker=second_user, blocked=first_user)
    ).exists()


def can_view_night_out_photos(owner, viewer):
    if owner.pk == viewer.pk:
        return True
    if has_block_between(owner, viewer):
        return False
    if owner.pk in mutual_friend_ids(viewer):
        return True
    if not (
        owner.open_to_meet
        and viewer.open_to_meet
        and owner.is_fully_verified
        and viewer.is_fully_verified
    ):
        return False
    owner_pin = LocationPin.objects.filter(user=owner, expires_at__gt=timezone.now()).first()
    viewer_pin = LocationPin.objects.filter(user=viewer, expires_at__gt=timezone.now()).first()
    return bool(
        owner_pin
        and viewer_pin
        and haversine_m(
            viewer_pin.latitude,
            viewer_pin.longitude,
            owner_pin.latitude,
            owner_pin.longitude,
        ) <= viewer.discovery_radius_km * 1000
    )


def night_out_story_data(owner, viewer):
    if not can_view_night_out_photos(owner, viewer):
        return []
    return list(
        NightOutPhoto.objects.filter(
            user=owner,
            created_at__gte=timezone.now() - timedelta(hours=24),
        )
        .order_by("created_at", "pk")
        .values("id", "image_url", "created_at", "use_for_discover")
    )


def can_message_directly(first_user, second_user):
    return (
        first_user.account_type == "user"
        and second_user.account_type == "user"
        and not has_block_between(first_user, second_user)
        and (
            second_user.pk in mutual_friend_ids(first_user)
            or is_discovery_match(first_user, second_user)
        )
    )


def haversine_m(lat1, lon1, lat2, lon2):
    radius = 6_371_000
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    delta_phi = math.radians(lat2 - lat1)
    delta_lambda = math.radians(lon2 - lon1)
    value = math.sin(delta_phi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(delta_lambda / 2) ** 2
    value = min(1.0, max(0.0, value))
    return radius * 2 * math.atan2(math.sqrt(value), math.sqrt(1 - value))


def location_data(viewer, pin):
    owner = pin.user
    friends = mutual_friend_ids(viewer)
    is_friend = owner.pk in friends
    trusted = owner.trusted_users.filter(pk=viewer.pk).exists()
    if owner.pk != viewer.pk:
        if owner.visibility == "friends" and not is_friend:
            return None
        if owner.visibility == "trusted" and not trusted:
            return None
    data = LocationPinSerializer(pin).data
    if owner.pk != viewer.pk and owner.visibility == "everyone" and not is_friend and not trusted:
        if pin.venue_id:
            data["latitude"] = None
            data["longitude"] = None
            data["neighborhood"] = pin.venue.neighborhood
        else:
            data["latitude"] = round(pin.latitude, 2)
            data["longitude"] = round(pin.longitude, 2)
        data["fuzzed"] = True
    return data


class RegisterView(APIView):
    permission_classes = [permissions.AllowAny]
    authentication_classes = []

    @transaction.atomic
    def post(self, request):
        serializer = RegisterSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        accepted_at = timezone.now()
        user = User.objects.create_user(
            username=data["username"],
            email=data["email"],
            phone=data["phone"],
            date_of_birth=data["date_of_birth"],
            password=data["password"],
            terms_accepted_at=accepted_at,
            privacy_notice_acknowledged_at=accepted_at,
            legal_version=LEGAL_DOCUMENT_VERSION,
        )
        queue_transactional_email(
            user.email,
            "Welcome to Klink!",
            (
                f"Hi {user.username},\n\n"
                "Welcome to Klink! Your account is almost ready. Verify your email "
                "and phone in the app to finish setting it up.\n\n"
                "If you did not create this account, you can ignore this email."
            ),
        )
        for channel in ("email", "phone"):
            code = "000000" if settings.DEBUG else f"{secrets.randbelow(1_000_000):06d}"
            VerificationCode.objects.create(
                user=user,
                channel=channel,
                code=VerificationCode.hash_code(user.pk, channel, code),
                expires_at=timezone.now() + timedelta(minutes=10),
            )
            if channel == "email":
                queue_transactional_email(
                    user.email,
                    "Your Klink! verification code",
                    f"Your Klink! verification code is {code}. It expires in 10 minutes.",
                    expires=600,
                )
            elif settings.DEBUG:
                print(f"Klink! development SMS for {user.phone}: {code}")
        return Response(
            {
                "message": (
                    "Account created. Check your email and the Django terminal for verification codes."
                    if settings.DEBUG
                    else "Account created. Check your email for a verification code. "
                    "SMS delivery is not configured, so phone verification is unavailable."
                ),
                "username": user.username,
            },
            status=status.HTTP_201_CREATED,
        )


class VerifyView(APIView):
    permission_classes = [permissions.AllowAny]
    authentication_classes = []

    def post(self, request):
        username = request.data.get("username", "")
        channel = request.data.get("channel", "")
        code = request.data.get("code", "")
        if channel not in {"email", "phone"}:
            raise ValidationError({"channel": "Choose email or phone."})
        user = get_object_or_404(User, username=username)
        verification = user.verification_codes.filter(
            channel=channel, consumed_at__isnull=True, expires_at__gt=timezone.now()
        ).order_by("-created_at").first()
        if not verification or not verification.is_valid(code):
            raise ValidationError({"code": "The verification code is invalid or expired."})
        verification.consumed_at = timezone.now()
        verification.save(update_fields=["consumed_at"])
        setattr(user, f"{channel}_verified", True)
        user.save(update_fields=[f"{channel}_verified"])
        return Response({"verified": True, "fully_verified": user.is_fully_verified})


class ResendVerificationEmailView(APIView):
    permission_classes = [permissions.AllowAny]
    authentication_classes = []

    @transaction.atomic
    def post(self, request):
        email = serializers.EmailField().run_validation(request.data.get("email", ""))
        user = User.objects.filter(email__iexact=email, email_verified=False).first()
        if user:
            now = timezone.now()
            latest = user.verification_codes.filter(
                channel="email",
                consumed_at__isnull=True,
            ).order_by("-created_at").first()
            if not latest or latest.created_at <= now - timedelta(minutes=1):
                user.verification_codes.filter(
                    channel="email",
                    consumed_at__isnull=True,
                ).update(consumed_at=now)
                code = "000000" if settings.DEBUG else f"{secrets.randbelow(1_000_000):06d}"
                VerificationCode.objects.create(
                    user=user,
                    channel="email",
                    code=VerificationCode.hash_code(user.pk, "email", code),
                    expires_at=now + timedelta(minutes=10),
                )
                queue_transactional_email(
                    user.email,
                    "Your Klink! verification code",
                    f"Your Klink! verification code is {code}. It expires in 10 minutes.",
                    expires=600,
                )
        return Response(
            {"detail": "If that account can receive a new verification email, a code has been sent."},
            status=status.HTTP_202_ACCEPTED,
        )


class LoginView(APIView):
    permission_classes = [permissions.AllowAny]
    authentication_classes = []

    def post(self, request):
        user = authenticate(
            request,
            username=request.data.get("username", ""),
            password=request.data.get("password", ""),
        )
        if not user:
            return Response({"detail": "Username or password is incorrect."}, status=status.HTTP_400_BAD_REQUEST)
        if user.account_type != "user":
            return Response({"detail": "Use the establishment sign-in screen for this account."}, status=status.HTTP_403_FORBIDDEN)
        if not user.is_fully_verified:
            return Response({"detail": "Verify both your email and phone before signing in."}, status=status.HTTP_403_FORBIDDEN)
        token, _ = Token.objects.get_or_create(user=user)
        record_engagement(user, "login")
        refresh = RefreshToken.for_user(user)
        return Response({
            "token": token.key,
            "access": str(refresh.access_token),
            "refresh": str(refresh),
            "username": user.username,
            "email": user.email,
            "date_of_birth": user.date_of_birth,
        })


class LogoutView(APIView):
    def post(self, request):
        Token.objects.filter(user=request.user).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class DiscoverySettingsView(APIView):
    def patch(self, request):
        user_account_required(request)
        user = request.user
        open_to_meet = request.data.get("open_to_meet", user.open_to_meet)
        radius = request.data.get("radius_km", user.discovery_radius_km)
        bio = request.data.get("bio", user.bio)
        if not isinstance(open_to_meet, bool):
            raise ValidationError({"open_to_meet": "This field must be true or false."})
        if isinstance(radius, bool) or not isinstance(radius, int) or not 1 <= radius <= 100:
            raise ValidationError({"radius_km": "Choose a radius between 1 and 100 km."})
        if not isinstance(bio, str) or len(bio) > 240:
            raise ValidationError({"bio": "Your bio must be 240 characters or fewer."})
        if open_to_meet:
            if not user.is_fully_verified:
                raise ValidationError({"open_to_meet": "Verify your email and phone before enabling discovery."})
            if not LocationPin.objects.filter(user=user, expires_at__gt=timezone.now()).exists():
                raise ValidationError({"open_to_meet": "Share a temporary location pin before enabling nearby discovery."})
        user.open_to_meet = open_to_meet
        user.discovery_radius_km = radius
        user.bio = bio.strip()
        user.save(update_fields=["open_to_meet", "discovery_radius_km", "bio"])
        notify_app("discovery_updated")
        return Response({
            "open_to_meet": user.open_to_meet,
            "radius_km": user.discovery_radius_km,
            "bio": user.bio,
        })


class DiscoveryCardsView(APIView):
    def get(self, request):
        expire_pins()
        request.user.refresh_from_db(fields=["open_to_meet", "discovery_radius_km", "share_location"])
        user_account_required(request)
        user = request.user
        if not user.open_to_meet:
            return Response({"detail": "Turn on Open to meet to discover nearby people."}, status=status.HTTP_403_FORBIDDEN)
        pin = LocationPin.objects.filter(user=user, expires_at__gt=timezone.now()).first()
        if not pin:
            raise ValidationError({"location": "Share a temporary location pin to see people nearby."})
        radius = request.query_params.get("radius_km", user.discovery_radius_km)
        try:
            radius = int(radius)
        except (TypeError, ValueError):
            raise ValidationError({"radius_km": "Radius must be a whole number between 1 and 100 km."})
        if not 1 <= radius <= 100:
            raise ValidationError({"radius_km": "Choose a radius between 1 and 100 km."})

        candidates = LocationPin.objects.filter(
            expires_at__gt=timezone.now(),
            user__account_type="user",
            user__open_to_meet=True,
            user__share_location=True,
            user__email_verified=True,
            user__phone_verified=True,
        ).exclude(user=user).select_related("user")
        excluded_ids = set(
            DiscoveryBlock.objects.filter(blocker=user).values_list("blocked_id", flat=True)
        )
        excluded_ids.update(mutual_friend_ids(user))
        excluded_ids.update(
            DiscoveryBlock.objects.filter(blocked=user).values_list("blocker_id", flat=True)
        )
        excluded_ids.update(
            DiscoverySwipe.objects.filter(swiper=user).values_list("target_id", flat=True)
        )
        excluded_ids.update(
            DiscoverySwipe.objects.filter(
                target=user, direction=DiscoverySwipe.PASS
            ).values_list("swiper_id", flat=True)
        )
        candidates = candidates.exclude(user_id__in=excluded_ids)

        if connection.vendor == "postgresql":
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT id
                    FROM buddy_locationpin
                    WHERE expires_at > %s
                      AND user_id <> %s
                      AND EXISTS (
                          SELECT 1 FROM buddy_user
                          WHERE buddy_user.id = buddy_locationpin.user_id
                            AND buddy_user.account_type = 'user'
                            AND buddy_user.open_to_meet = TRUE
                            AND buddy_user.share_location = TRUE
                            AND buddy_user.email_verified = TRUE
                            AND buddy_user.phone_verified = TRUE
                      )
                      AND ST_DWithin(
                          ST_SetSRID(ST_MakePoint(longitude, latitude), 4326)::geography,
                          ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography,
                          %s
                      )
                    """,
                    [timezone.now(), user.pk, pin.longitude, pin.latitude, radius * 1000],
                )
                spatial_ids = [row[0] for row in cursor.fetchall()]
            candidates = candidates.filter(pk__in=spatial_ids)

        cards = []
        for candidate_pin in candidates[:1000]:
            distance_km = haversine_m(
                pin.latitude, pin.longitude, candidate_pin.latitude, candidate_pin.longitude
            ) / 1000
            if distance_km > radius:
                continue
            candidate = candidate_pin.user
            age = None
            if candidate.date_of_birth:
                today = timezone.localdate()
                age = today.year - candidate.date_of_birth.year - (
                    (today.month, today.day) < (candidate.date_of_birth.month, candidate.date_of_birth.day)
                )
            cards.append({
                "user_id": candidate.pk,
                "username": candidate.username,
                "profile_photo_url": candidate.profile_photo_url,
                "age": age,
                "bio": candidate.bio,
                "drink": candidate.current_drink,
                "venue_name": candidate_pin.venue.name if candidate_pin.venue_id else None,
                "distance_km": round(distance_km * 2) / 2,
                "stories": night_out_story_data(candidate, user),
                "discover_photos": list(
                    candidate.night_out_photos.filter(
                        created_at__gte=timezone.now() - timedelta(hours=24),
                        use_for_discover=True,
                    )
                    .order_by("created_at", "pk")
                    .values_list("image_url", flat=True)
                ),
            })
        cards.sort(key=lambda card: card["distance_km"])
        return Response(cards[:50])

    def post(self, request):
        expire_pins()
        request.user.refresh_from_db(fields=["open_to_meet", "discovery_radius_km"])
        user_account_required(request)
        if not request.user.open_to_meet:
            raise ValidationError({"open_to_meet": "Turn on Open to meet before swiping."})
        try:
            target_id = int(request.data.get("user_id"))
        except (TypeError, ValueError):
            raise ValidationError({"user_id": "A valid user ID is required."})
        direction = request.data.get("direction")
        if direction not in {DiscoverySwipe.LIKE, DiscoverySwipe.PASS}:
            raise ValidationError({"direction": "Choose like or pass."})
        target = get_object_or_404(
            User,
            pk=target_id,
            account_type="user",
            open_to_meet=True,
            share_location=True,
        )
        if target.pk == request.user.pk:
            raise ValidationError({"user_id": "You cannot swipe on yourself."})
        own_pin = LocationPin.objects.filter(
            user=request.user, expires_at__gt=timezone.now()
        ).first()
        target_pin = LocationPin.objects.filter(
            user=target, expires_at__gt=timezone.now()
        ).first()
        if not own_pin or not target_pin:
            raise ValidationError({"location": "Both users need an active location to match."})
        if target.email_verified is not True or target.phone_verified is not True:
            raise ValidationError({"user_id": "Only verified users can be matched."})
        if target.pk in mutual_friend_ids(request.user):
            raise ValidationError({"user_id": "You are already friends with this person."})
        if haversine_m(
            own_pin.latitude, own_pin.longitude, target_pin.latitude, target_pin.longitude
        ) > request.user.discovery_radius_km * 1000:
            raise ValidationError({"distance": "This user is outside your discovery radius."})
        if DiscoveryBlock.objects.filter(
            models.Q(blocker=request.user, blocked=target)
            | models.Q(blocker=target, blocked=request.user)
        ).exists():
            return Response({"matched": False})
        swipe, created = DiscoverySwipe.objects.get_or_create(
            swiper=request.user,
            target=target,
            defaults={"direction": direction},
        )
        if not created and swipe.direction != direction:
            raise ValidationError({"direction": "A swipe cannot be changed."})
        if created:
            record_engagement(
                request.user,
                "discovery_like" if direction == DiscoverySwipe.LIKE else "discovery_pass",
            )
        matched = False
        if direction == DiscoverySwipe.LIKE and DiscoverySwipe.objects.filter(
            swiper=target, target=request.user, direction=DiscoverySwipe.LIKE
        ).exists():
            first, second = sorted([request.user, target], key=lambda account: account.pk)
            match, matched = DiscoveryMatch.objects.get_or_create(user_one=first, user_two=second)
            if matched:
                notify_user(request.user.pk, "discovery_match", {"username": target.username})
                notify_user(target.pk, "discovery_match", {"username": request.user.username})
            else:
                matched = True
        return Response({"matched": matched, "username": target.username if matched else None})


class DiscoveryMatchesView(APIView):
    def get(self, request):
        user_account_required(request)
        matches = DiscoveryMatch.objects.filter(
            models.Q(user_one=request.user) | models.Q(user_two=request.user)
        ).select_related("user_one", "user_two").order_by("-created_at")
        return Response([
            {
                "user_id": match.user_two_id if match.user_one_id == request.user.pk else match.user_one_id,
                "username": match.user_two.username if match.user_one_id == request.user.pk else match.user_one.username,
                "matched_at": match.created_at,
            }
            for match in matches
        ])


def conversation_data(conversation, viewer):
    participants = list(
        conversation.participants.order_by("username").values(
            "id", "username", "profile_photo_url"
        )
    )
    for participant in participants:
        participant_user = User.objects.get(pk=participant["id"])
        participant["stories"] = night_out_story_data(participant_user, viewer)
    membership = conversation.memberships.get(user=viewer)
    last_message = conversation.messages.select_related("sender").order_by(
        "-created_at", "-pk"
    ).first()
    unread_count = conversation.messages.filter(
        created_at__gt=membership.last_read_at or membership.joined_at,
    ).exclude(sender=viewer).count()
    title = conversation.title
    if conversation.chat_type == "direct":
        title = next(
            (participant["username"] for participant in participants if participant["id"] != viewer.pk),
            "Direct message",
        )
    return {
        "id": conversation.pk,
        "chat_type": conversation.chat_type,
        "title": title,
        "participants": participants,
        "last_message": (
            {
                "body": last_message.body,
                "sender": last_message.sender.username,
                "created_at": last_message.created_at,
            }
            if last_message
            else None
        ),
        "updated_at": conversation.updated_at,
        "unread_count": unread_count,
    }


class ConversationListView(APIView):
    def get(self, request):
        user_account_required(request)
        memberships = ConversationParticipant.objects.filter(
            user=request.user
        ).select_related("conversation")
        conversations = []
        for membership in memberships:
            conversation = membership.conversation
            if conversation.chat_type == "direct":
                other = conversation.participants.exclude(pk=request.user.pk).first()
                if not other or not can_message_directly(request.user, other):
                    continue
            conversations.append(conversation_data(conversation, request.user))
        conversations.sort(key=lambda item: item["updated_at"], reverse=True)
        return Response(conversations)

    @transaction.atomic
    def post(self, request):
        user_account_required(request)
        chat_type = request.data.get("chat_type", "direct")
        if chat_type == "direct":
            try:
                target_id = int(request.data.get("user_id"))
            except (TypeError, ValueError):
                raise ValidationError({"user_id": "A valid user ID is required."})
            target = get_object_or_404(User, pk=target_id, account_type="user")
            if target.pk == request.user.pk or not can_message_directly(request.user, target):
                raise PermissionDenied("Direct chats are only available to mutual crew or discovery matches.")
            low_id, high_id = sorted([request.user.pk, target.pk])
            conversation, _ = Conversation.objects.get_or_create(
                chat_type="direct",
                direct_key=f"{low_id}:{high_id}",
                defaults={"created_by": request.user},
            )
            ConversationParticipant.objects.get_or_create(
                conversation=conversation, user=request.user
            )
            ConversationParticipant.objects.get_or_create(
                conversation=conversation, user=target
            )
            return Response(conversation_data(conversation, request.user))

        if chat_type != "group":
            raise ValidationError({"chat_type": "Choose direct or group."})
        participant_ids = request.data.get("participant_ids")
        if not isinstance(participant_ids, list) or len(participant_ids) < 2:
            raise ValidationError({"participant_ids": "Choose at least two crew members for a group chat."})
        if len(set(participant_ids)) != len(participant_ids):
            raise ValidationError({"participant_ids": "A participant can only be selected once."})
        try:
            participant_ids = [int(value) for value in participant_ids]
        except (TypeError, ValueError):
            raise ValidationError({"participant_ids": "Participant IDs must be valid users."})
        crew_ids = mutual_friend_ids(request.user)
        if any(value not in crew_ids for value in participant_ids):
            raise PermissionDenied("Group chats can only include mutual crew members.")
        users = list(User.objects.filter(pk__in=participant_ids, account_type="user"))
        if len(users) != len(participant_ids):
            raise ValidationError({"participant_ids": "One or more selected users could not be found."})
        if any(has_block_between(request.user, user) for user in users):
            raise PermissionDenied("A blocked user cannot be added to your group chat.")
        title = str(request.data.get("title", "")).strip()
        if not title or len(title) > 100:
            raise ValidationError({"title": "Add a group name of up to 100 characters."})
        conversation = Conversation.objects.create(
            chat_type="group",
            title=title,
            created_by=request.user,
        )
        ConversationParticipant.objects.bulk_create([
            ConversationParticipant(conversation=conversation, user=user)
            for user in [request.user, *users]
        ])
        return Response(conversation_data(conversation, request.user), status=status.HTTP_201_CREATED)


class ConversationMessagesView(APIView):
    def get_conversation(self, request, conversation_id):
        user_account_required(request)
        conversation = get_object_or_404(
            Conversation.objects.filter(participants=request.user), pk=conversation_id
        )
        if conversation.chat_type == "direct":
            other = conversation.participants.exclude(pk=request.user.pk).first()
            if not other or not can_message_directly(request.user, other):
                raise PermissionDenied("This direct chat is no longer available.")
        return conversation

    def get(self, request, conversation_id):
        conversation = self.get_conversation(request, conversation_id)
        membership = conversation.memberships.get(user=request.user)
        membership.last_read_at = timezone.now()
        membership.save(update_fields=["last_read_at"])
        messages = conversation.messages.select_related("sender").order_by(
            "-created_at", "-pk"
        )[:100]
        return Response([
            {
                "id": message.pk,
                "sender_id": message.sender_id,
                "sender": message.sender.username,
                "body": message.body,
                "created_at": message.created_at,
            }
            for message in reversed(list(messages))
        ])

    def post(self, request, conversation_id):
        conversation = self.get_conversation(request, conversation_id)
        body = request.data.get("body")
        if not isinstance(body, str) or not body.strip() or len(body.strip()) > 2000:
            raise ValidationError({"body": "Messages must contain 1 to 2000 characters."})
        message = ChatMessage.objects.create(
            conversation=conversation,
            sender=request.user,
            body=body.strip(),
        )
        conversation.updated_at = message.created_at
        conversation.save(update_fields=["updated_at"])
        for participant_id in conversation.participants.exclude(
            pk=request.user.pk
        ).values_list("pk", flat=True):
            notify_user(
                participant_id,
                "chat_message",
                {"conversation_id": conversation.pk},
            )
        return Response(
            {
                "id": message.pk,
                "sender_id": message.sender_id,
                "sender": request.user.username,
                "body": message.body,
                "created_at": message.created_at,
            },
            status=status.HTTP_201_CREATED,
        )


class DiscoveryBlockView(APIView):
    def post(self, request):
        user_account_required(request)
        try:
            target_id = int(request.data.get("user_id"))
        except (TypeError, ValueError):
            raise ValidationError({"user_id": "A valid user ID is required."})
        target = get_object_or_404(User, pk=target_id, account_type="user")
        if target.pk == request.user.pk:
            raise ValidationError({"user_id": "You cannot block yourself."})
        DiscoveryBlock.objects.get_or_create(blocker=request.user, blocked=target)
        first, second = sorted([request.user, target], key=lambda account: account.pk)
        DiscoveryMatch.objects.filter(user_one=first, user_two=second).delete()
        return Response({"blocked": True})


class DiscoveryUnblockView(APIView):
    def post(self, request):
        user_account_required(request)
        try:
            target_id = int(request.data.get("user_id"))
        except (TypeError, ValueError):
            raise ValidationError({"user_id": "A valid user ID is required."})
        DiscoveryBlock.objects.filter(blocker=request.user, blocked_id=target_id).delete()
        return Response({"unblocked": True})


class RealtimeTicketView(APIView):
    def post(self, request):
        import hashlib
        import secrets

        value = secrets.token_urlsafe(32)
        digest = hashlib.sha256(value.encode()).hexdigest()
        WebSocketTicket.objects.create(
            user=request.user,
            token_hash=digest,
            expires_at=timezone.now() + timedelta(seconds=60),
        )
        return Response({"ticket": value, "expires_in": 60}, status=status.HTTP_201_CREATED)


class EstablishmentRegisterView(APIView):
    permission_classes = [permissions.AllowAny]
    authentication_classes = []

    @transaction.atomic
    def post(self, request):
        if request.data.get("terms_accepted") is not True:
            raise ValidationError({"terms_accepted": "You must accept the Terms of Service to create an account."})
        if request.data.get("privacy_acknowledged") is not True:
            raise ValidationError({"privacy_acknowledged": "You must acknowledge the Data Privacy Notice to create an account."})
        email = str(request.data.get("email", "")).strip().lower()
        business_name = str(request.data.get("business_name", "")).strip()
        password = request.data.get("password", "")
        kind = request.data.get("establishment_type", "")
        if not business_name or len(business_name) > 160:
            raise ValidationError({"business_name": "A business name of up to 160 characters is required."})
        if kind not in {choice[0] for choice in Establishment.TYPE_CHOICES}:
            raise ValidationError({"establishment_type": "Choose a valid business type."})
        if not email or len(email) > 150 or User.objects.filter(email__iexact=email).exists():
            raise ValidationError({"email": "A valid, unused email address is required."})
        if not isinstance(password, str) or len(password) < 12:
            raise ValidationError({"password": "Use a password of at least 12 characters."})
        from django.contrib.auth.password_validation import validate_password

        accepted_at = timezone.now()
        user = User(
            username=email,
            email=email,
            account_type="establishment",
            terms_accepted_at=accepted_at,
            privacy_notice_acknowledged_at=accepted_at,
            legal_version=LEGAL_DOCUMENT_VERSION,
        )
        validate_password(password, user=user)
        user.set_password(password)
        user.save()
        establishment = Establishment.objects.create(
            user=user,
            business_name=business_name,
            establishment_type=kind,
            contact_email=email,
            contact_phone=str(request.data.get("contact_phone", ""))[:32],
            website=str(request.data.get("website", ""))[:200],
        )
        account_label = establishment.get_establishment_type_display().lower()
        queue_transactional_email(
            establishment.contact_email,
            f"We received your Klink! {account_label} application",
            (
                f"Hi {establishment.business_name},\n\n"
                f"We received your {account_label} account application. It is now "
                "pending review by the Klink! team. We will email you when its "
                "review status changes.\n\n"
                "You can sign in to check your account status in the app."
            ),
        )
        token, _ = Token.objects.get_or_create(user=user)
        record_engagement(user, "login")
        return Response({
            "token": token.key,
            "account_type": "establishment",
            "verification_status": establishment.verification_status,
            "business_name": establishment.business_name,
        }, status=status.HTTP_201_CREATED)


class EstablishmentLoginView(APIView):
    permission_classes = [permissions.AllowAny]
    authentication_classes = []

    def post(self, request):
        email = str(request.data.get("email", "")).strip().lower()
        account = User.objects.filter(email__iexact=email, account_type="establishment").first()
        user = authenticate(request, username=account.username if account else "", password=request.data.get("password", ""))
        if not user or user.account_type != "establishment":
            return Response({"detail": "Email or password is incorrect."}, status=status.HTTP_400_BAD_REQUEST)
        token, _ = Token.objects.get_or_create(user=user)
        record_engagement(user, "login")
        return Response({
            "token": token.key,
            "account_type": "establishment",
            "business_name": user.establishment.business_name,
            "verification_status": user.establishment.verification_status,
        })


class EstablishmentDashboardView(APIView):
    def get(self, request):
        establishment = establishment_account_required(request)
        now = timezone.now()
        venues = establishment.venues.annotate(
            live_checkins=models.Count("pins", filter=models.Q(pins__expires_at__gt=now), distinct=True),
            fan_count=models.Count("favorites", distinct=True),
        ).order_by("name")
        venue_ids = list(venues.values_list("id", flat=True))
        pin_count = LocationPin.objects.filter(venue_id__in=venue_ids, expires_at__gt=now).count()
        voucher_count = VoucherClaim.objects.filter(
            venue_id__in=venue_ids, expires_at__gt=timezone.now(), redeemed_at__isnull=True
        ).count()
        return Response({
            "business_name": establishment.business_name,
            "establishment_type": establishment.establishment_type,
            "contact_email": establishment.contact_email,
            "contact_phone": establishment.contact_phone,
            "website": establishment.website,
            "verification_status": establishment.verification_status,
            "logo_url": establishment.logo_url,
            "social_links": establishment.social_links,
            "artist_bio": establishment.artist_bio,
            "genres": establishment.genres,
            "fan_count": establishment.favorites.count(),
            "venues": EstablishmentVenueSerializer(venues, many=True).data,
            "events": EventSerializer(establishment.events.select_related("venue"), many=True).data,
            "active_checkins": pin_count,
            "active_vouchers": voucher_count,
        })

    def post(self, request):
        establishment = establishment_account_required(request)
        if establishment.verification_status != "verified":
            raise ValidationError({"verification_status": "An administrator must verify this establishment before it can publish venues."})
        serializer = EstablishmentVenueSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        venue = serializer.save(establishment=establishment)
        queue_transactional_email(
            establishment.contact_email,
            f"Your venue {venue.name} is listed on Klink!",
            (
                f"Hi {establishment.business_name},\n\n"
                f"{venue.name} in {venue.neighborhood} has been added to Klink! "
                "and is now available in the app.\n\n"
                "You can manage this listing from your establishment dashboard."
            ),
        )
        notify_app("venues_updated")
        return Response(EstablishmentVenueSerializer(venue).data, status=status.HTTP_201_CREATED)

    def patch(self, request):
        establishment = establishment_account_required(request)
        venue_id = request.data.get("venue_id")
        venue = get_object_or_404(establishment.venues.all(), pk=venue_id)
        serializer = EstablishmentVenueSerializer(venue, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        venue = serializer.save()
        notify_app("venues_updated")
        return Response(EstablishmentVenueSerializer(venue).data)

    def delete(self, request):
        establishment = establishment_account_required(request)
        venue = get_object_or_404(establishment.venues.all(), pk=request.data.get("venue_id"))
        venue.is_active = False
        venue.save(update_fields=["is_active"])
        notify_app("venues_updated")
        return Response(status=status.HTTP_204_NO_CONTENT)


class EstablishmentEventsView(APIView):
    def get(self, request):
        establishment = establishment_account_required(request)
        events = establishment.events.select_related("venue")
        return Response(EventSerializer(events, many=True).data)

    def post(self, request):
        establishment = establishment_account_required(request)
        if establishment.verification_status != "verified":
            raise ValidationError({"verification_status": "An administrator must verify this account before it can submit events."})
        serializer = EventSerializer(
            data=request.data,
            context={"establishment": establishment},
        )
        serializer.is_valid(raise_exception=True)
        event = serializer.save(establishment=establishment)
        queue_transactional_email(
            establishment.contact_email,
            f"We received your Klink! event: {event.title}",
            (
                f"Hi {establishment.business_name},\n\n"
                f"We received “{event.title}” at {event.venue.name}. It is pending "
                "review and will appear publicly in Klink! after approval. We will "
                "email you when its review status changes."
            ),
        )
        return Response(
            EventSerializer(event).data,
            status=status.HTTP_201_CREATED,
        )


class EstablishmentEventDetailView(APIView):
    def patch(self, request, event_id):
        establishment = establishment_account_required(request)
        if establishment.verification_status != "verified":
            raise ValidationError({"verification_status": "An administrator must verify this account before it can update events."})
        event = get_object_or_404(
            establishment.events.select_related("venue"),
            pk=event_id,
        )
        serializer = EventSerializer(
            event,
            data=request.data,
            partial=True,
            context={"establishment": establishment},
        )
        serializer.is_valid(raise_exception=True)
        changed = any(
            getattr(event, field) != value
            for field, value in serializer.validated_data.items()
        )
        if changed:
            event = serializer.save(
                approval_status="pending",
                reviewed_at=None,
                reviewed_by=None,
            )
            queue_transactional_email(
                establishment.contact_email,
                f"Your updated Klink! event is awaiting review: {event.title}",
                (
                    f"Hi {establishment.business_name},\n\n"
                    f"We received your updates to “{event.title}”. The event is pending "
                    "review again and will appear publicly in Klink! after approval."
                ),
            )
        else:
            event = serializer.save()
        return Response(EventSerializer(event).data)


class EventListView(APIView):
    def get(self, request):
        query = request.query_params.get("q", "").strip()
        events = Event.objects.filter(
            approval_status="approved",
            ends_at__gt=timezone.now(),
            venue__is_active=True,
        ).select_related("venue", "establishment")
        if query:
            record_engagement(request.user, "event_search")
            events = events.filter(
                models.Q(title__icontains=query)
                | models.Q(description__icontains=query)
                | models.Q(venue__name__icontains=query)
                | models.Q(venue__neighborhood__icontains=query)
                | models.Q(establishment__business_name__icontains=query)
            )
        return Response(EventSerializer(events, many=True).data)


class EventCalendarView(APIView):
    def get(self, request):
        user_account_required(request)
        events = Event.objects.filter(
            calendar_entries__user=request.user,
            approval_status="approved",
            starts_at__gt=timezone.now(),
            venue__is_active=True,
        ).select_related("venue", "establishment").distinct()
        return Response(EventSerializer(events, many=True).data)

    def post(self, request):
        user_account_required(request)
        try:
            event_id = int(request.data.get("event_id"))
        except (TypeError, ValueError):
            raise ValidationError({"event_id": "A valid event ID is required."})
        event = get_object_or_404(
            Event.objects.select_related("venue", "establishment"),
            pk=event_id,
            approval_status="approved",
            starts_at__gt=timezone.now(),
            venue__is_active=True,
        )
        _, created = EventCalendarEntry.objects.get_or_create(user=request.user, event=event)
        return Response(
            EventSerializer(event).data,
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )

    def delete(self, request):
        user_account_required(request)
        try:
            event_id = int(request.query_params.get("event_id"))
        except (TypeError, ValueError):
            raise ValidationError({"event_id": "A valid event ID is required."})
        EventCalendarEntry.objects.filter(user=request.user, event_id=event_id).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class FavoritesView(APIView):
    def get(self, request):
        user_account_required(request)
        favorites = request.user.favorites.select_related(
            "venue__establishment", "event__venue", "event__establishment", "establishment"
        )
        items = [favorite_item(favorite) for favorite in favorites]
        venue_ids = [favorite.venue_id for favorite in favorites if favorite.venue_id]
        establishment_ids = [
            favorite.establishment_id for favorite in favorites if favorite.establishment_id
        ]
        event_ids = [favorite.event_id for favorite in favorites if favorite.event_id]
        future_events = Event.objects.filter(
            approval_status="approved",
            starts_at__gt=timezone.now(),
            venue__is_active=True,
        ).filter(
            models.Q(venue_id__in=venue_ids)
            | models.Q(establishment_id__in=establishment_ids)
            | models.Q(pk__in=event_ids)
        ).select_related("venue", "establishment").distinct()
        return Response({
            "items": items,
            "upcoming_events": EventSerializer(future_events, many=True).data,
        })

    def post(self, request):
        user_account_required(request)
        kind = request.data.get("kind")
        try:
            target_id = int(request.data.get("id"))
        except (TypeError, ValueError):
            raise ValidationError({"id": "A valid item ID is required."})
        target = favorite_target(kind, target_id)
        favorite, created = Favorite.objects.get_or_create(user=request.user, **target)
        return Response(
            favorite_item(
                Favorite.objects.select_related(
                    "venue__establishment", "event__venue", "event__establishment", "establishment"
                ).get(pk=favorite.pk)
            ),
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )

    def delete(self, request):
        user_account_required(request)
        kind = request.query_params.get("kind")
        try:
            target_id = int(request.query_params.get("id"))
        except (TypeError, ValueError):
            raise ValidationError({"id": "A valid item ID is required."})
        target = favorite_target(kind, target_id, public=False)
        Favorite.objects.filter(user=request.user, **target).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class FavoriteSearchView(APIView):
    def get(self, request):
        user_account_required(request)
        query = request.query_params.get("q", "").strip()
        favorites = request.user.favorites
        favorite_venue_ids = set(favorites.exclude(venue__isnull=True).values_list("venue_id", flat=True))
        favorite_event_ids = set(favorites.exclude(event__isnull=True).values_list("event_id", flat=True))
        favorite_establishment_ids = set(
            favorites.exclude(establishment__isnull=True).values_list("establishment_id", flat=True)
        )
        venues = Venue.objects.filter(is_active=True).select_related("establishment").annotate(
            fan_count=models.Count("favorites", distinct=True)
        )
        artists = Establishment.objects.filter(
            verification_status="verified",
            establishment_type__in=["artist", "event", "concert"],
        ).annotate(fan_count=models.Count("favorites", distinct=True))
        events = Event.objects.filter(
            approval_status="approved",
            ends_at__gt=timezone.now(),
            venue__is_active=True,
        ).select_related("venue", "establishment").annotate(
            fan_count=models.Count("favorites", distinct=True)
        )
        if query:
            venues = venues.filter(
                models.Q(name__icontains=query)
                | models.Q(kind__icontains=query)
                | models.Q(neighborhood__icontains=query)
                | models.Q(address__icontains=query)
                | models.Q(description__icontains=query)
                | models.Q(establishment__business_name__icontains=query)
            )
            artists = artists.filter(business_name__icontains=query)
            events = events.filter(
                models.Q(title__icontains=query)
                | models.Q(description__icontains=query)
                | models.Q(venue__name__icontains=query)
                | models.Q(establishment__business_name__icontains=query)
            )
        results = [
            {
                "kind": "venue",
                "id": venue.pk,
                "name": venue.name,
                "subtitle": " · ".join(filter(None, [venue.kind, venue.neighborhood])),
                "image_url": venue.image_url or (venue.establishment.logo_url if venue.establishment_id else ""),
                "fan_count": venue.fan_count,
                "is_favorited": venue.pk in favorite_venue_ids,
                "social_links": venue.establishment.social_links if venue.establishment_id else {},
            }
            for venue in venues.order_by("name")[:50]
        ]
        results.extend(
            {
                "kind": "artist" if artist.establishment_type == "artist" else "organizer",
                "id": artist.pk,
                "name": artist.business_name,
                "subtitle": artist.get_establishment_type_display(),
                "image_url": artist.logo_url,
                "fan_count": artist.fan_count,
                "is_favorited": artist.pk in favorite_establishment_ids,
                "social_links": artist.social_links,
            }
            for artist in artists.order_by("business_name")[:50]
        )
        results.extend(
            {
                "kind": "event",
                "id": event.pk,
                "name": event.title,
                "subtitle": f"{event.venue.name} · {timezone.localtime(event.starts_at).strftime('%b %d, %I:%M %p')}",
                "image_url": event.poster_url,
                "fan_count": event.fan_count,
                "is_favorited": event.pk in favorite_event_ids,
                "starts_at": event.starts_at,
                "ticket_url": event.ticket_url,
                "social_links": event.establishment.social_links,
            }
            for event in events.order_by("starts_at")[:50]
        )
        return Response(results)


class EventEngagementView(APIView):
    def post(self, request, event_id):
        user_account_required(request)
        event = get_object_or_404(
            Event.objects.select_related("establishment", "venue"),
            pk=event_id,
            approval_status="approved",
            ends_at__gt=timezone.now(),
            venue__is_active=True,
        )
        action_name = request.data.get("action")
        if action_name not in {"view", "ticket_click"}:
            raise ValidationError({"action": "Choose view or ticket_click."})
        if event.establishment.user_id != request.user.pk:
            record_engagement(
                request.user,
                "event_view" if action_name == "view" else "ticket_click",
                event=event,
                venue=event.venue,
            )
        if action_name == "ticket_click":
            return Response({"ticket_url": event.ticket_url})
        return Response({"tracked": True})


class HeatmapView(APIView):
    def get(self, request):
        try:
            south = float(request.query_params.get("south", -90))
            west = float(request.query_params.get("west", -180))
            north = float(request.query_params.get("north", 90))
            east = float(request.query_params.get("east", 180))
        except (TypeError, ValueError):
            raise ValidationError({"bounds": "Map bounds must be numeric coordinates."})
        if not (-90 <= south < north <= 90 and -180 <= west < east <= 180):
            raise ValidationError({"bounds": "Map bounds are outside valid latitude/longitude ranges."})
        record_engagement(request.user, "map_view")
        pins = LocationPin.objects.filter(
            expires_at__gt=timezone.now(),
            latitude__gte=south,
            latitude__lte=north,
            longitude__gte=west,
            longitude__lte=east,
        )
        if connection.vendor == "postgresql":
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT floor(latitude * 100)::integer AS lat_cell,
                           floor(longitude * 100)::integer AS lon_cell,
                           COUNT(*) AS activity
                    FROM buddy_locationpin
                    WHERE expires_at > %s
                      AND latitude BETWEEN %s AND %s
                      AND longitude BETWEEN %s AND %s
                    GROUP BY lat_cell, lon_cell
                    HAVING COUNT(*) >= 3
                    """,
                    [timezone.now(), south, north, west, east],
                )
                cells = cursor.fetchall()
        else:
            from django.db.models import Count, F, FloatField, Value
            from django.db.models.functions import Cast, Floor

            cells = list(
                pins.annotate(
                    lat_cell=Floor(Cast(F("latitude") * Value(100.0), FloatField())),
                    lon_cell=Floor(Cast(F("longitude") * Value(100.0), FloatField())),
                )
                .values("lat_cell", "lon_cell")
                .annotate(activity=Count("id"))
                .filter(activity__gte=3)
                .values_list("lat_cell", "lon_cell", "activity")
            )
        heat = [
            {
                "latitude": (int(lat_cell) + 0.5) / 100,
                "longitude": (int(lon_cell) + 0.5) / 100,
                "activity_level": min(5, int(count) // 3),
            }
            for lat_cell, lon_cell, count in cells
        ]
        search = request.query_params.get("q", "").strip()
        search_terms = [search]
        if search.lower().endswith("s"):
            search_terms.append(search[:-1])
        venue_queryset = Venue.objects.select_related("establishment").filter(
            is_active=True,
            latitude__isnull=False,
            longitude__isnull=False,
        )
        if search:
            filters = models.Q()
            for term in search_terms:
                filters |= (
                    models.Q(name__icontains=term)
                    | models.Q(kind__icontains=term)
                    | models.Q(neighborhood__icontains=term)
                    | models.Q(address__icontains=term)
                    | models.Q(description__icontains=term)
                )
            venue_queryset = venue_queryset.filter(filters)
        venue_activity = (
            pins.exclude(venue__isnull=True)
            .values("venue_id", "venue__name", "venue__kind", "venue__latitude",
                    "venue__longitude", "venue__is_featured")
            .annotate(activity=models.Count("id"))
        )
        activity_by_venue = {item["venue_id"]: item["activity"] for item in venue_activity}
        favorite_venue_ids = set(
            Favorite.objects.filter(user=request.user, venue__isnull=False)
            .values_list("venue_id", flat=True)
        )
        favorite_event_ids = set(
            Favorite.objects.filter(user=request.user, event__isnull=False)
            .values_list("event_id", flat=True)
        )
        next_events = Event.objects.filter(
            approval_status="approved",
            ends_at__gt=timezone.now(),
            venue__is_active=True,
        ).select_related("venue", "establishment").order_by("starts_at")
        event_by_venue = {}
        for event in next_events:
            event_by_venue.setdefault(event.venue_id, event)
        venues = [
            {
                "id": venue.id,
                "name": venue.name,
                "kind": venue.kind,
                "neighborhood": venue.neighborhood,
                "address": venue.address,
                "description": venue.description,
                "latitude": venue.latitude,
                "longitude": venue.longitude,
                "featured": venue.is_featured,
                "activity_level": min(5, activity_by_venue.get(venue.id, 0) // 3),
                "image_url": venue.image_url,
                "logo_url": venue.establishment.logo_url if venue.establishment_id else "",
                "crowd_level": venue.crowd_level,
                "listing_type": "venue",
                "is_favorited": venue.id in favorite_venue_ids,
                "social_links": venue.establishment.social_links if venue.establishment_id else {},
                **(
                    {
                        "event_id": event_by_venue[venue.id].id,
                        "event_title": event_by_venue[venue.id].title,
                        "event_description": event_by_venue[venue.id].description,
                        "event_starts_at": event_by_venue[venue.id].starts_at,
                        "poster_url": event_by_venue[venue.id].poster_url,
                        "ticket_url": event_by_venue[venue.id].ticket_url,
                        "organizer_name": event_by_venue[venue.id].establishment.business_name,
                        "organizer_social_links": event_by_venue[venue.id].establishment.social_links,
                    }
                    if venue.id in event_by_venue
                    else {}
                ),
            }
            for venue in venue_queryset
        ]
        today = timezone.localdate()
        live_events = Event.objects.filter(
            approval_status="approved",
            starts_at__date=today,
            ends_at__gt=timezone.now(),
            venue__is_active=True,
        ).filter(
            models.Q(latitude__isnull=False, longitude__isnull=False)
            | models.Q(venue__latitude__isnull=False, venue__longitude__isnull=False)
        ).select_related("venue", "establishment")
        map_events = [
            {
                "id": -event.id,
                "event_id": event.id,
                "name": event.title,
                "kind": "event",
                "neighborhood": event.venue.neighborhood,
                "address": event.venue.address,
                "description": event.description,
                "latitude": event.latitude if event.latitude is not None else event.venue.latitude,
                "longitude": event.longitude if event.longitude is not None else event.venue.longitude,
                "featured": True,
                "activity_level": 0,
                "image_url": event.poster_url,
                "logo_url": event.establishment.logo_url or event.venue.image_url,
                "crowd_level": event.venue.crowd_level,
                "listing_type": "event",
                "is_favorited": event.id in favorite_event_ids,
                "organizer_social_links": event.establishment.social_links,
                "event_title": event.title,
                "event_description": event.description,
                "event_starts_at": event.starts_at,
                "poster_url": event.poster_url,
                "ticket_url": event.ticket_url,
                "organizer_name": event.establishment.business_name,
            }
            for event in live_events
        ]
        return Response({
            "heat": heat,
            "venues": venues,
            "map_events": map_events,
            "privacy_threshold": 3,
        })


class DashboardView(APIView):
    def get(self, request):
        expire_pins()
        user = request.user
        friends = mutual_friend_ids(user)
        locations = []
        for pin in LocationPin.objects.select_related("user", "venue").filter(expires_at__gt=timezone.now()):
            if pin.user_id == user.pk or pin.user_id in friends or pin.user.visibility == "everyone":
                data = location_data(user, pin)
                if data:
                    locations.append(data)
        crews = list(
            User.objects.filter(pk__in=friends)
            .values("username", "current_drink")
            .order_by("username")
        )
        venues = Venue.objects.filter(is_active=True).annotate(
            fan_count=models.Count("favorites", distinct=True)
        )
        outings = Outing.objects.filter(
            is_active=True,
            ends_at__gt=timezone.now(),
            host__in=friends | {user.pk},
        ).distinct()
        alerts = SafetyAlert.objects.filter(
            user__in=User.objects.filter(trusted_users=user)
        ).exclude(acknowledged_by=user).order_by("-created_at")[:10]
        return Response({
            "user": {
                "username": user.username,
                "account_type": user.account_type,
                "visibility": user.visibility,
                "pin_duration_hours": user.pin_duration_hours,
                "share_location": user.share_location,
                "current_drink": user.current_drink,
                "verified": user.is_fully_verified,
                "trusted_count": user.trusted_users.count(),
                "open_to_meet": user.open_to_meet,
                "discovery_radius_km": user.discovery_radius_km,
                "bio": user.bio,
                "first_name": user.first_name,
                "last_name": user.last_name,
                "phone": user.phone or "",
                "profile_photo_url": user.profile_photo_url,
                "preferences": user.preferences,
                "stories": night_out_story_data(user, user),
            },
            "friends": crews,
            "locations": locations,
            "venues": VenueSerializer(venues, many=True).data,
            "outings": OutingSerializer(outings, many=True, context={"request": request}).data,
            "safety_alerts": SafetyAlertSerializer(alerts, many=True).data,
        })


class SettingsView(APIView):
    def patch(self, request):
        user = request.user
        visibility = request.data.get("visibility", user.visibility)
        if visibility not in {"everyone", "friends", "trusted"}:
            raise ValidationError({"visibility": "Choose everyone, friends, or trusted."})
        duration = request.data.get("pin_duration_hours", user.pin_duration_hours)
        if isinstance(duration, bool) or duration not in (1, 2, 4, 8):
            raise ValidationError({"pin_duration_hours": "Choose 1, 2, 4, or 8 hours."})
        share = request.data.get("share_location", user.share_location)
        if not isinstance(share, bool):
            raise ValidationError({"share_location": "This field must be true or false."})
        user.visibility = visibility
        user.pin_duration_hours = duration
        user.share_location = share
        if not share:
            user.open_to_meet = False
        user.save(update_fields=["visibility", "pin_duration_hours", "share_location", "open_to_meet"])
        if not share:
            LocationPin.objects.filter(user=user).delete()
        notify_app("activity_updated")
        return Response({
            "visibility": user.visibility,
            "pin_duration_hours": user.pin_duration_hours,
            "share_location": user.share_location,
        })


class UserProfileView(APIView):
    def get(self, request):
        return Response(UserProfileSerializer(request.user).data)

    def patch(self, request):
        serializer = UserProfileSerializer(request.user, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)


class MemberProfileView(APIView):
    def get(self, request, user_id):
        user_account_required(request)
        member = get_object_or_404(User, pk=user_id, account_type="user")
        if member.pk != request.user.pk:
            if has_block_between(request.user, member) or not (
                member.pk in mutual_friend_ids(request.user)
                or is_discovery_match(request.user, member)
            ):
                raise PermissionDenied("This profile is available to mutual crew and discovery matches.")
        pin = LocationPin.objects.filter(
            user=member, expires_at__gt=timezone.now()
        ).select_related("venue", "user").first()
        location = location_data(request.user, pin) if pin else None
        return Response({
            "user_id": member.pk,
            "username": member.username,
            "first_name": member.first_name,
            "last_name": member.last_name,
            "bio": member.bio,
            "profile_photo_url": member.profile_photo_url,
            "current_drink": member.current_drink,
            "location": location,
            "photos": list(member.photos.values("id", "image_url", "created_at")),
            "stories": night_out_story_data(member, request.user),
        })


class UserPhotosView(APIView):
    def get(self, request):
        user_account_required(request)
        return Response(list(request.user.photos.values("id", "image_url", "created_at")))

    def post(self, request):
        user_account_required(request)
        image_url = serializers.URLField().run_validation(request.data.get("image_url"))
        if not image_url.startswith("https://"):
            raise ValidationError({"image_url": "Photo URLs must use HTTPS."})
        photo = UserPhoto.objects.create(user=request.user, image_url=image_url)
        return Response(
            {"id": photo.pk, "image_url": photo.image_url, "created_at": photo.created_at},
            status=status.HTTP_201_CREATED,
        )


class NightOutPhotosView(APIView):
    def get(self, request):
        user_account_required(request)
        try:
            owner_id = int(request.query_params.get("user_id", request.user.pk))
        except (TypeError, ValueError):
            raise ValidationError({"user_id": "A valid user ID is required."})
        owner = get_object_or_404(User, pk=owner_id, account_type="user")
        if not can_view_night_out_photos(owner, request.user):
            raise PermissionDenied("Night Out photos are visible to mutual crew and nearby opted-in Discover users.")
        return Response(night_out_story_data(owner, request.user))

    def post(self, request):
        user_account_required(request)
        outing_id = request.data.get("outing_id")
        outing = None
        if outing_id not in (None, ""):
            try:
                outing_id = int(outing_id)
            except (TypeError, ValueError):
                raise ValidationError({"outing_id": "Choose an active Night Out."})
            outing = get_object_or_404(
                Outing.objects.filter(
                    is_active=True,
                    ends_at__gt=timezone.now(),
                    members=request.user,
                ),
                pk=outing_id,
            )
        image_url = serializers.URLField().run_validation(request.data.get("image_url"))
        if not image_url.startswith("https://"):
            raise ValidationError({"image_url": "Photo URLs must use HTTPS."})
        use_for_discover = request.data.get("use_for_discover", False)
        if not isinstance(use_for_discover, bool):
            raise ValidationError({"use_for_discover": "This field must be true or false."})
        photo = NightOutPhoto.objects.create(
            user=request.user,
            outing=outing,
            image_url=image_url,
            use_for_discover=use_for_discover,
        )
        notify_app("night_out_updated")
        return Response(
            {
                "id": photo.pk,
                "image_url": photo.image_url,
                "created_at": photo.created_at,
                "use_for_discover": photo.use_for_discover,
            },
            status=status.HTTP_201_CREATED,
        )

    def patch(self, request):
        user_account_required(request)
        try:
            photo_id = int(request.data.get("photo_id"))
        except (TypeError, ValueError):
            raise ValidationError({"photo_id": "A valid photo ID is required."})
        use_for_discover = request.data.get("use_for_discover")
        if not isinstance(use_for_discover, bool):
            raise ValidationError({"use_for_discover": "This field must be true or false."})
        photo = get_object_or_404(NightOutPhoto, pk=photo_id, user=request.user)
        photo.use_for_discover = use_for_discover
        photo.save(update_fields=["use_for_discover"])
        notify_app("night_out_updated")
        return Response({
            "id": photo.pk,
            "image_url": photo.image_url,
            "created_at": photo.created_at,
            "use_for_discover": photo.use_for_discover,
        })


class EstablishmentProfileView(APIView):
    def get(self, request):
        establishment = establishment_account_required(request)
        return Response(EstablishmentProfileSerializer(establishment).data)

    def patch(self, request):
        establishment = establishment_account_required(request)
        serializer = EstablishmentProfileSerializer(establishment, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)


class CloudinarySignatureView(APIView):
    def post(self, request):
        kind = request.data.get("kind")
        if kind not in {"profile", "user_photo", "night_out", "establishment", "venue", "gallery", "event"}:
            raise ValidationError({"kind": "Choose profile, user_photo, establishment, venue, gallery, or event."})
        resource_type = request.data.get("resource_type", "image")
        if resource_type not in {"image", "video"}:
            raise ValidationError({"resource_type": "Choose image or video."})
        if resource_type == "video" and kind != "gallery":
            raise ValidationError({"resource_type": "Videos can only be uploaded to a venue gallery."})
        if kind in {"profile", "user_photo", "night_out"}:
            user_account_required(request)
        else:
            establishment = establishment_account_required(request)
            if kind in {"venue", "gallery", "event"} and establishment.verification_status != "verified":
                raise ValidationError({"verification_status": "Verify this establishment before uploading listing media."})
        cloud_name = getattr(settings, "CLOUDINARY_CLOUD_NAME", "")
        api_key = getattr(settings, "CLOUDINARY_API_KEY", "")
        api_secret = getattr(settings, "CLOUDINARY_API_SECRET", "")
        if not cloud_name or not api_key or not api_secret:
            return Response(
                {"detail": "Cloudinary uploads are not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        timestamp = int(time.time())
        folder = f"klink/{kind}/{request.user.pk}"
        public_id = uuid.uuid4().hex
        parameters = {"folder": folder, "public_id": public_id, "timestamp": timestamp}
        to_sign = "&".join(f"{key}={parameters[key]}" for key in sorted(parameters))
        signature = hashlib.sha1(f"{to_sign}{api_secret}".encode()).hexdigest()
        return Response({
            "cloud_name": cloud_name,
            "api_key": api_key,
            "folder": folder,
            "public_id": public_id,
            "timestamp": timestamp,
            "signature": signature,
            "resource_type": resource_type,
        })


class FriendsView(APIView):
    def get(self, request):
        friends = mutual_friend_ids(request.user)
        return Response([
            {
                "user_id": friend.pk,
                "username": friend.username,
                "current_drink": friend.current_drink,
                "profile_photo_url": friend.profile_photo_url,
                "stories": night_out_story_data(friend, request.user),
                "trusted": request.user.trusted_users.filter(pk=friend.pk).exists(),
            }
            for friend in User.objects.filter(pk__in=friends).order_by("username")
        ])

    def post(self, request):
        username = str(request.data.get("username", "")).strip()
        friend = get_object_or_404(User, username__iexact=username)
        if friend.pk == request.user.pk:
            raise ValidationError({"username": "You cannot add yourself."})
        if not request.user.is_fully_verified or not friend.is_fully_verified:
            raise ValidationError({"username": "Both accounts must be verified before connecting."})
        trusted = request.data.get("trusted", False)
        if not isinstance(trusted, bool):
            raise ValidationError({"trusted": "This field must be true or false."})
        Friendship.objects.get_or_create(from_user=request.user, to_user=friend, defaults={"accepted": True})
        Friendship.objects.get_or_create(from_user=friend, to_user=request.user, defaults={"accepted": True})
        if trusted:
            request.user.trusted_users.add(friend)
        return Response({
            "username": friend.username,
            "trusted": request.user.trusted_users.filter(pk=friend.pk).exists(),
        }, status=status.HTTP_201_CREATED)

    def patch(self, request):
        friend = get_object_or_404(User, username=request.data.get("username", ""))
        if friend.pk not in mutual_friend_ids(request.user):
            raise ValidationError({"username": "Only mutual friends can be added to your trusted crew."})
        trusted = request.data.get("trusted")
        if not isinstance(trusted, bool):
            raise ValidationError({"trusted": "This field must be true or false."})
        if trusted:
            request.user.trusted_users.add(friend)
        else:
            request.user.trusted_users.remove(friend)
        return Response({"username": friend.username, "trusted": trusted})


class LocationView(APIView):
    def get(self, request):
        expire_pins()
        friends = mutual_friend_ids(request.user)
        pins = LocationPin.objects.select_related("user", "venue").filter(expires_at__gt=timezone.now())
        visible = []
        for pin in pins:
            if pin.user_id == request.user.pk or pin.user_id in friends or pin.user.visibility == "everyone":
                item = location_data(request.user, pin)
                if item:
                    visible.append(item)
        return Response(visible)

    def post(self, request):
        user = request.user
        if not user.share_location:
            raise ValidationError({"share_location": "Enable location sharing before posting a pin."})
        try:
            latitude = float(request.data["latitude"])
            longitude = float(request.data["longitude"])
        except (KeyError, TypeError, ValueError):
            raise ValidationError({"location": "Valid latitude and longitude are required."})
        if not -90 <= latitude <= 90 or not -180 <= longitude <= 180:
            raise ValidationError({"location": "Coordinates are outside valid ranges."})
        venue = None
        venue_id = request.data.get("venue_id")
        if venue_id:
            venue = get_object_or_404(Venue, pk=venue_id, is_active=True)
            if venue.latitude is not None and haversine_m(latitude, longitude, venue.latitude, venue.longitude) > venue.geofence_radius_m:
                raise ValidationError({"venue_id": "You must be inside the venue geofence to check in."})
        old_pin = LocationPin.objects.filter(user=user).select_related("venue").first()
        if old_pin and old_pin.venue_id and old_pin.venue.latitude is not None:
            if haversine_m(latitude, longitude, old_pin.venue.latitude, old_pin.venue.longitude) > old_pin.venue.geofence_radius_m:
                old_pin.delete()
                if not venue:
                    User.objects.filter(pk=user.pk).update(open_to_meet=False)
                    notify_app("activity_updated")
                    return Response({"expired": True, "detail": "Your pin was removed after leaving the venue."})
        pin, _ = LocationPin.objects.update_or_create(
            user=user,
            defaults={
                "venue": venue,
                "latitude": latitude,
                "longitude": longitude,
                "expires_at": timezone.now() + timedelta(hours=user.pin_duration_hours),
            },
        )
        if venue:
            record_engagement(user, "venue_checkin", venue=venue)
        notify_app("activity_updated")
        return Response(LocationPinSerializer(pin).data, status=status.HTTP_200_OK)

    def delete(self, request):
        LocationPin.objects.filter(user=request.user).delete()
        User.objects.filter(pk=request.user.pk).update(open_to_meet=False)
        notify_app("activity_updated")
        return Response(status=status.HTTP_204_NO_CONTENT)


class StatusView(APIView):
    def patch(self, request):
        drink = request.data.get("current_drink", "")
        if not isinstance(drink, str) or len(drink) > 80:
            raise ValidationError({"current_drink": "Drink status must be at most 80 characters."})
        request.user.current_drink = drink
        request.user.save(update_fields=["current_drink"])
        return Response({"current_drink": request.user.current_drink})


class VenueViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = Venue.objects.filter(is_active=True)
    serializer_class = VenueSerializer

    @action(detail=True, methods=["post"])
    def claim(self, request, pk=None):
        venue = self.get_object()
        if not venue.is_partner or not venue.partner_offer:
            raise ValidationError({"venue": "This venue has no active partner offer."})
        claim = VoucherClaim.objects.create(
            user=request.user,
            venue=venue,
            code=f"BB-{secrets.token_hex(4).upper()}",
            expires_at=timezone.now() + timedelta(minutes=30),
        )
        return Response({
            "code": claim.code,
            "venue": venue.name,
            "offer": venue.partner_offer,
            "expires_at": claim.expires_at,
        }, status=status.HTTP_201_CREATED)


class OutingViewSet(viewsets.ModelViewSet):
    serializer_class = OutingSerializer

    def get_queryset(self):
        expire_pins()
        friends = mutual_friend_ids(self.request.user)
        return Outing.objects.filter(
            is_active=True,
            ends_at__gt=timezone.now(),
        ).filter(host__in=friends | {self.request.user.pk}).distinct()

    def create(self, request, *args, **kwargs):
        venue_id = request.data.get("venue")
        venue = get_object_or_404(Venue, pk=venue_id, is_active=True) if venue_id else None
        title = str(request.data.get("title", "")).strip()[:100]
        if not title:
            raise ValidationError({"title": "Give your night out a name."})
        outing = Outing.objects.create(
            host=request.user,
            venue=venue,
            title=title,
            ends_at=timezone.now() + timedelta(hours=8),
        )
        outing.members.add(request.user)
        record_engagement(request.user, "outing_created", venue=venue)
        return Response(self.get_serializer(outing).data, status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        return Response({"detail": "Outings can only be joined, not edited."}, status=status.HTTP_405_METHOD_NOT_ALLOWED)

    def partial_update(self, request, *args, **kwargs):
        return self.update(request, *args, **kwargs)

    def destroy(self, request, *args, **kwargs):
        outing = self.get_object()
        if outing.host_id != request.user.pk:
            return Response({"detail": "Only the host can end this outing."}, status=status.HTTP_403_FORBIDDEN)
        outing.is_active = False
        outing.save(update_fields=["is_active"])
        notify_app("night_out_updated")
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"])
    def join(self, request, pk=None):
        outing = self.get_object()
        friends = mutual_friend_ids(request.user)
        if outing.host_id != request.user.pk and outing.host_id not in friends:
            return Response({"detail": "Only friends can join this outing."}, status=status.HTTP_403_FORBIDDEN)
        outing.members.add(request.user)
        return Response(self.get_serializer(outing).data)

class CheerView(APIView):
    def post(self, request):
        username = request.data.get("username", "")
        friend = get_object_or_404(User, username=username)
        if friend.pk not in mutual_friend_ids(request.user):
            raise ValidationError({"username": "Cheers can only be sent to a mutual friend."})
        if not friend.is_fully_verified:
            raise ValidationError({"username": "This friend is not verified."})
        return Response({"sent": True, "to": friend.username, "message": f"Cheers sent to {friend.username}!"})


class SafetyView(APIView):
    def get(self, request):
        incoming = SafetyAlert.objects.filter(user__in=User.objects.filter(trusted_users=request.user))
        alerts = incoming.exclude(acknowledged_by=request.user).order_by("-created_at")[:10]
        return Response({
            "alerts": SafetyAlertSerializer(alerts, many=True).data,
            "check_in": SafetyCheckIn.objects.filter(user=request.user).order_by("-created_at").values("status", "created_at").first(),
        })

    def post(self, request):
        action_name = request.data.get("action")
        if action_name == "tap_out":
            contacts = request.user.trusted_users.all()
            if not contacts.exists():
                raise ValidationError({"trusted_crew": "Add at least one trusted crew member before using Tap Out."})
            lat, lon = request.data.get("latitude"), request.data.get("longitude")
            if (lat is None) != (lon is None):
                raise ValidationError({"location": "Send both latitude and longitude, or neither."})
            if lat is not None and lon is not None:
                try:
                    lat, lon = float(lat), float(lon)
                except (TypeError, ValueError):
                    raise ValidationError({"location": "Coordinates must be numbers."})
                if not -90 <= lat <= 90 or not -180 <= lon <= 180:
                    raise ValidationError({"location": "Coordinates are outside valid ranges."})
            alert = SafetyAlert.objects.create(
                user=request.user,
                latitude=lat,
                longitude=lon,
                message="I need a safe way home. Please check in.",
            )
            return Response({
                "sent": True,
                "trusted_contacts": list(contacts.values_list("username", flat=True)),
                "location_shared": lat is not None and lon is not None,
                "alert_id": alert.pk,
            }, status=status.HTTP_201_CREATED)
        if action_name == "home_safe":
            checkin = SafetyCheckIn.objects.create(user=request.user, status="home")
            return Response({"status": checkin.status, "created_at": checkin.created_at}, status=status.HTTP_201_CREATED)
        alert_id = request.data.get("alert_id")
        if alert_id:
            alert = get_object_or_404(SafetyAlert, pk=alert_id, user__in=User.objects.filter(trusted_users=request.user))
            alert.acknowledged_by.add(request.user)
            return Response({"acknowledged": True})
        raise ValidationError({"action": "Choose tap_out or home_safe."})
