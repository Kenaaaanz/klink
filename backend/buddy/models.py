import hashlib
import hmac
from django.contrib.auth.models import AbstractUser
from django.conf import settings
from django.db import models
from django.utils import timezone


class User(AbstractUser):
    ACCOUNT_TYPE_CHOICES = [("user", "User"), ("establishment", "Establishment")]
    VISIBILITY_CHOICES = [
        ("everyone", "Everyone (fuzzed)"),
        ("friends", "Mutual friends"),
        ("trusted", "Trusted crew"),
    ]

    email = models.EmailField(unique=True)
    phone = models.CharField(max_length=32, unique=True, null=True, blank=True)
    date_of_birth = models.DateField(null=True, blank=True)
    account_type = models.CharField(max_length=16, choices=ACCOUNT_TYPE_CHOICES, default="user")
    terms_accepted_at = models.DateTimeField(null=True, blank=True)
    privacy_notice_acknowledged_at = models.DateTimeField(null=True, blank=True)
    legal_version = models.CharField(max_length=32, blank=True)
    email_verified = models.BooleanField(default=False)
    phone_verified = models.BooleanField(default=False)
    visibility = models.CharField(max_length=12, choices=VISIBILITY_CHOICES, default="trusted")
    pin_duration_hours = models.PositiveSmallIntegerField(default=2)
    share_location = models.BooleanField(default=True)
    current_drink = models.CharField(max_length=80, blank=True)
    bio = models.CharField(max_length=240, blank=True)
    profile_photo_url = models.URLField(blank=True)
    preferences = models.JSONField(default=list, blank=True)
    open_to_meet = models.BooleanField(default=False)
    discovery_radius_km = models.PositiveSmallIntegerField(default=10)
    trusted_users = models.ManyToManyField("self", symmetrical=False, blank=True, related_name="trusted_by")
    REQUIRED_FIELDS = ["email", "phone", "date_of_birth"]

    @property
    def is_fully_verified(self):
        return self.email_verified and self.phone_verified


class Establishment(models.Model):
    TYPE_CHOICES = [
        ("bar", "Bar"),
        ("club", "Club"),
        ("sports", "Sports complex"),
        ("event", "Event organizer"),
        ("artist", "Artist / performer"),
        ("concert", "Concert organizer"),
    ]
    STATUS_CHOICES = [
        ("pending", "Pending review"),
        ("verified", "Verified"),
        ("rejected", "Rejected"),
    ]

    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name="establishment")
    business_name = models.CharField(max_length=160)
    establishment_type = models.CharField(max_length=16, choices=TYPE_CHOICES)
    contact_email = models.EmailField()
    contact_phone = models.CharField(max_length=32, blank=True)
    website = models.URLField(blank=True)
    logo_url = models.URLField(blank=True)
    social_links = models.JSONField(default=dict, blank=True)
    artist_bio = models.CharField(max_length=1000, blank=True)
    genres = models.JSONField(default=list, blank=True)
    verification_status = models.CharField(max_length=16, choices=STATUS_CHOICES, default="pending")
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return self.business_name


class VerificationCode(models.Model):
    CHANNEL_CHOICES = [("email", "Email"), ("phone", "Phone")]
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="verification_codes")
    channel = models.CharField(max_length=8, choices=CHANNEL_CHOICES)
    code = models.CharField(max_length=64)
    expires_at = models.DateTimeField()
    consumed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def is_valid(self, value):
        digest = self.hash_code(self.user_id, self.channel, value)
        return (
            hmac.compare_digest(self.code, digest)
            and self.consumed_at is None
            and self.expires_at > timezone.now()
        )

    @staticmethod
    def hash_code(user_id, channel, value):
        message = f"{user_id}:{channel}:{value}".encode()
        return hmac.new(settings.SECRET_KEY.encode(), message, hashlib.sha256).hexdigest()


class Friendship(models.Model):
    from_user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="friend_requests_sent")
    to_user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="friend_requests_received")
    accepted = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["from_user", "to_user"], name="unique_friendship_direction"),
            models.CheckConstraint(condition=~models.Q(from_user=models.F("to_user")), name="no_self_friendship"),
        ]


class Venue(models.Model):
    KIND_CHOICES = [
        ("bar", "Bar"),
        ("club", "Club"),
        ("sports", "Sports complex"),
        ("event", "Event"),
        ("concert", "Concert"),
        ("artist", "Artist / performance"),
        ("other", "Other"),
    ]
    establishment = models.ForeignKey(
        Establishment, on_delete=models.CASCADE, null=True, blank=True, related_name="venues"
    )
    name = models.CharField(max_length=120)
    kind = models.CharField(max_length=16, choices=KIND_CHOICES, default="bar")
    neighborhood = models.CharField(max_length=100)
    address = models.CharField(max_length=240, blank=True)
    description = models.CharField(max_length=500, blank=True)
    image_url = models.URLField(blank=True)
    media_urls = models.JSONField(default=list, blank=True)
    opening_hours = models.CharField(max_length=500, blank=True)
    reservation_url = models.URLField(blank=True)
    amenities = models.JSONField(default=list, blank=True)
    vibe = models.CharField(max_length=80, blank=True)
    crowd_level = models.CharField(
        max_length=24,
        default="Chill",
        choices=[
            ("Poppin", "Poppin"),
            ("Chill", "Chill"),
            ("Packed", "Packed"),
            ("Busy", "Busy"),
            ("Quiet", "Quiet"),
        ],
    )
    trending_drink = models.CharField(max_length=80, blank=True)
    latitude = models.FloatField(null=True, blank=True)
    longitude = models.FloatField(null=True, blank=True)
    geofence_radius_m = models.PositiveIntegerField(default=150)
    is_partner = models.BooleanField(default=False)
    partner_offer = models.CharField(max_length=180, blank=True)
    is_featured = models.BooleanField(default=False)
    event_starts_at = models.DateTimeField(null=True, blank=True)
    event_ends_at = models.DateTimeField(null=True, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ["name"]


class Event(models.Model):
    APPROVAL_CHOICES = [
        ("pending", "Pending review"),
        ("approved", "Approved"),
        ("rejected", "Rejected"),
    ]

    establishment = models.ForeignKey(
        Establishment, on_delete=models.CASCADE, related_name="events"
    )
    venue = models.ForeignKey(Venue, on_delete=models.CASCADE, related_name="events")
    latitude = models.FloatField(null=True, blank=True)
    longitude = models.FloatField(null=True, blank=True)
    title = models.CharField(max_length=160)
    description = models.CharField(max_length=1000, blank=True)
    poster_url = models.URLField()
    ticket_url = models.URLField()
    starts_at = models.DateTimeField()
    ends_at = models.DateTimeField()
    approval_status = models.CharField(
        max_length=16, choices=APPROVAL_CHOICES, default="pending"
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="reviewed_events",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["starts_at", "title"]

    def __str__(self):
        return self.title


class Favorite(models.Model):
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="favorites"
    )
    venue = models.ForeignKey(
        Venue, on_delete=models.CASCADE, null=True, blank=True, related_name="favorites"
    )
    event = models.ForeignKey(
        Event, on_delete=models.CASCADE, null=True, blank=True, related_name="favorites"
    )
    establishment = models.ForeignKey(
        Establishment, on_delete=models.CASCADE, null=True, blank=True, related_name="favorites"
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.CheckConstraint(
                condition=(
                    models.Q(venue__isnull=False, event__isnull=True, establishment__isnull=True)
                    | models.Q(venue__isnull=True, event__isnull=False, establishment__isnull=True)
                    | models.Q(venue__isnull=True, event__isnull=True, establishment__isnull=False)
                ),
                name="favorite_has_one_target",
            ),
            models.UniqueConstraint(
                fields=["user", "venue"],
                condition=models.Q(venue__isnull=False),
                name="unique_user_favorite_venue",
            ),
            models.UniqueConstraint(
                fields=["user", "event"],
                condition=models.Q(event__isnull=False),
                name="unique_user_favorite_event",
            ),
            models.UniqueConstraint(
                fields=["user", "establishment"],
                condition=models.Q(establishment__isnull=False),
                name="unique_user_favorite_establishment",
            ),
        ]


class EventCalendarEntry(models.Model):
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="event_calendar_entries"
    )
    event = models.ForeignKey(
        Event, on_delete=models.CASCADE, related_name="calendar_entries"
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["event__starts_at", "event__title"]
        constraints = [
            models.UniqueConstraint(fields=["user", "event"], name="unique_user_event_calendar_entry"),
        ]


class EngagementEvent(models.Model):
    TYPE_CHOICES = [
        ("login", "User login"),
        ("map_view", "Map view"),
        ("event_search", "Event search"),
        ("event_view", "Event detail view"),
        ("ticket_click", "Ticket link click"),
        ("venue_checkin", "Venue check-in"),
        ("discovery_like", "Discovery like"),
        ("discovery_pass", "Discovery pass"),
        ("outing_created", "Outing created"),
    ]

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="engagement_events",
    )
    event = models.ForeignKey(
        Event, on_delete=models.SET_NULL, null=True, blank=True, related_name="engagements"
    )
    venue = models.ForeignKey(
        Venue, on_delete=models.SET_NULL, null=True, blank=True, related_name="engagements"
    )
    event_type = models.CharField(max_length=24, choices=TYPE_CHOICES)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["event_type", "created_at"])]


class VoucherClaim(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="voucher_claims")
    venue = models.ForeignKey(Venue, on_delete=models.CASCADE, related_name="voucher_claims")
    code = models.CharField(max_length=16, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    redeemed_at = models.DateTimeField(null=True, blank=True)


class LocationPin(models.Model):
    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name="location_pin")
    venue = models.ForeignKey(Venue, on_delete=models.SET_NULL, null=True, blank=True, related_name="pins")
    latitude = models.FloatField()
    longitude = models.FloatField()
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()


class Outing(models.Model):
    host = models.ForeignKey(User, on_delete=models.CASCADE, related_name="hosted_outings")
    venue = models.ForeignKey(Venue, on_delete=models.SET_NULL, null=True, blank=True, related_name="outings")
    title = models.CharField(max_length=100)
    members = models.ManyToManyField(User, related_name="outings", blank=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    ends_at = models.DateTimeField()


class SafetyAlert(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="safety_alerts")
    latitude = models.FloatField(null=True, blank=True)
    longitude = models.FloatField(null=True, blank=True)
    message = models.CharField(max_length=240, default="I need a safe way home. Please check in.")
    created_at = models.DateTimeField(auto_now_add=True)
    acknowledged_by = models.ManyToManyField(User, related_name="acknowledged_alerts", blank=True)


class SafetyCheckIn(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="safety_checkins")
    status = models.CharField(max_length=24, choices=[("home", "Home safe"), ("check_in", "Check-in requested")])
    created_at = models.DateTimeField(auto_now_add=True)


class DiscoverySwipe(models.Model):
    LIKE = "like"
    PASS = "pass"
    DIRECTION_CHOICES = [(LIKE, "Like"), (PASS, "Pass")]

    swiper = models.ForeignKey(User, on_delete=models.CASCADE, related_name="discovery_swipes")
    target = models.ForeignKey(User, on_delete=models.CASCADE, related_name="received_discovery_swipes")
    direction = models.CharField(max_length=8, choices=DIRECTION_CHOICES)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["swiper", "target"], name="unique_discovery_swipe"),
            models.CheckConstraint(condition=~models.Q(swiper=models.F("target")), name="no_self_discovery_swipe"),
        ]


class DiscoveryMatch(models.Model):
    user_one = models.ForeignKey(User, on_delete=models.CASCADE, related_name="discovery_matches_as_one")
    user_two = models.ForeignKey(User, on_delete=models.CASCADE, related_name="discovery_matches_as_two")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["user_one", "user_two"], name="unique_discovery_match"),
            models.CheckConstraint(condition=models.Q(user_one__lt=models.F("user_two")), name="ordered_discovery_match"),
        ]


class DiscoveryBlock(models.Model):
    blocker = models.ForeignKey(User, on_delete=models.CASCADE, related_name="discovery_blocks")
    blocked = models.ForeignKey(User, on_delete=models.CASCADE, related_name="blocked_in_discovery")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["blocker", "blocked"], name="unique_discovery_block"),
            models.CheckConstraint(condition=~models.Q(blocker=models.F("blocked")), name="no_self_discovery_block"),
        ]


class UserPhoto(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="photos")
    image_url = models.URLField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]


class NightOutPhoto(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="night_out_photos")
    outing = models.ForeignKey(
        Outing, on_delete=models.SET_NULL, null=True, blank=True, related_name="photos"
    )
    image_url = models.URLField()
    use_for_discover = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at", "pk"]


class Conversation(models.Model):
    TYPE_CHOICES = [("direct", "Direct"), ("group", "Group")]

    chat_type = models.CharField(max_length=8, choices=TYPE_CHOICES)
    title = models.CharField(max_length=100, blank=True)
    direct_key = models.CharField(max_length=64, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="created_conversations",
    )
    participants = models.ManyToManyField(
        settings.AUTH_USER_MODEL,
        through="ConversationParticipant",
        related_name="conversations",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        ordering = ["-updated_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["direct_key"],
                condition=models.Q(chat_type="direct"),
                name="unique_direct_conversation",
            ),
        ]


class ConversationParticipant(models.Model):
    conversation = models.ForeignKey(
        Conversation, on_delete=models.CASCADE, related_name="memberships"
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="conversation_memberships",
    )
    joined_at = models.DateTimeField(auto_now_add=True)
    last_read_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["conversation", "user"], name="unique_conversation_participant"
            ),
        ]


class ChatMessage(models.Model):
    conversation = models.ForeignKey(
        Conversation, on_delete=models.CASCADE, related_name="messages"
    )
    sender = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="chat_messages"
    )
    body = models.CharField(max_length=2000)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at", "pk"]
        indexes = [models.Index(fields=["conversation", "created_at"])]


class WebSocketTicket(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="websocket_tickets")
    token_hash = models.CharField(max_length=64, unique=True)
    expires_at = models.DateTimeField()
    consumed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
