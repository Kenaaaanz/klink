from datetime import date, timedelta
from io import StringIO
from unittest.mock import patch

from django.contrib import admin
from django.core import mail
from django.core.management import call_command
from django.test import RequestFactory
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from .models import (
    DiscoveryMatch,
    DiscoverySwipe,
    EngagementEvent,
    Event,
    Establishment,
    Favorite,
    Friendship,
    LocationPin,
    NightOutPhoto,
    Outing,
    User,
    Venue,
)
from .tasks import send_transactional_email


class KlinkApiTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.user = User.objects.create_user(
            username="alice", email="alice@example.test", phone="+15551110001",
            date_of_birth=date(1990, 1, 1),
            email_verified=True, phone_verified=True,
        )
        self.friend = User.objects.create_user(
            username="bobby", email="bobby@example.test", phone="+15551110002",
            date_of_birth=date(1991, 1, 1),
            email_verified=True, phone_verified=True,
        )
        Friendship.objects.create(from_user=self.user, to_user=self.friend)
        Friendship.objects.create(from_user=self.friend, to_user=self.user)
        self.client.force_authenticate(self.user)

    def test_registration_rejects_underage_users(self):
        response = self.client.post("/api/auth/register/", {
            "username": "young", "email": "young@example.test", "phone": "+15551110003",
            "date_of_birth": (date.today() - timedelta(days=17 * 365)).isoformat(),
            "password": "StrongPassword123!",
            "terms_accepted": True,
            "privacy_acknowledged": True,
        })
        self.assertEqual(response.status_code, 400)
        self.assertIn("18 and over", str(response.data))

    def test_registration_accepts_users_who_are_exactly_18(self):
        today = date.today()
        try:
            eighteenth_birthday = date(today.year - 18, today.month, today.day)
        except ValueError:
            eighteenth_birthday = date(today.year - 18, 2, 28)
        response = self.client.post("/api/auth/register/", {
            "username": "adult18",
            "email": "adult18@example.test",
            "phone": "+15551110007",
            "date_of_birth": eighteenth_birthday.isoformat(),
            "password": "StrongPassword123!",
            "terms_accepted": True,
            "privacy_acknowledged": True,
        })
        self.assertEqual(response.status_code, 201, response.data)

    def test_registration_requires_terms_and_privacy_acknowledgement(self):
        response = self.client.post("/api/auth/register/", {
            "username": "no-consent",
            "email": "no-consent@example.test",
            "phone": "+15551110005",
            "date_of_birth": "1994-01-01",
            "password": "Str0ng!R3dWine123",
        }, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertFalse(User.objects.filter(username="no-consent").exists())

    @override_settings(DEBUG=False, CELERY_TASK_ALWAYS_EAGER=False)
    @patch("buddy.tasks.send_transactional_email.apply_async")
    def test_registration_queues_welcome_and_verification_emails_after_commit(self, enqueue_email):
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post("/api/auth/register/", {
                "username": "queuedbuddy",
                "email": "queuedbuddy@example.test",
                "phone": "+15551110006",
                "date_of_birth": "1994-01-01",
                "password": "Str0ng!R3dWine123",
                "terms_accepted": True,
                "privacy_acknowledged": True,
            }, format="json")

        self.assertEqual(response.status_code, 201)
        self.assertTrue(User.objects.filter(username="queuedbuddy").exists())
        self.assertEqual(enqueue_email.call_count, 2)
        queued_messages = [
            call.kwargs["args"][1:] for call in enqueue_email.call_args_list
        ]
        self.assertEqual(queued_messages[0][0], "Welcome to Klink!")
        verification = next(
            message for message in queued_messages
            if message[0] == "Your Klink! verification code"
        )
        self.assertRegex(verification[1], r"\b\d{6}\b")
        self.assertEqual(
            next(
                call.kwargs["expires"]
                for call in enqueue_email.call_args_list
                if call.kwargs["args"][1] == "Your Klink! verification code"
            ),
            600,
        )

    @override_settings(DEBUG=False, CELERY_TASK_ALWAYS_EAGER=False)
    @patch("buddy.tasks.send_transactional_email.apply_async")
    def test_resend_verification_email_queues_a_fresh_code(self, enqueue_email):
        registration = self.client.post("/api/auth/register/", {
            "username": "resendbuddy",
            "email": "resendbuddy@example.test",
            "phone": "+15551110008",
            "date_of_birth": "1994-01-01",
            "password": "Str0ng!R3dWine123",
            "terms_accepted": True,
            "privacy_acknowledged": True,
        }, format="json")
        self.assertEqual(registration.status_code, 201)
        user = User.objects.get(username="resendbuddy")
        previous_code = user.verification_codes.get(channel="email")
        user.verification_codes.filter(pk=previous_code.pk).update(
            created_at=timezone.now() - timedelta(minutes=2)
        )
        enqueue_email.reset_mock()
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post(
                "/api/auth/resend-verification-email/",
                {"email": user.email},
                format="json",
            )
        self.assertEqual(response.status_code, 202)
        self.assertEqual(enqueue_email.call_count, 1)
        previous_code.refresh_from_db()
        self.assertIsNotNone(previous_code.consumed_at)
        self.assertEqual(
            enqueue_email.call_args.kwargs["expires"],
            600,
        )
        code = enqueue_email.call_args.kwargs["args"][2].split(" is ", 1)[1].split(".", 1)[0]
        verification = user.verification_codes.filter(
            channel="email",
            consumed_at__isnull=True,
        ).latest("created_at")
        self.assertTrue(verification.is_valid(code))

    @override_settings(
        EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
        DEFAULT_FROM_EMAIL="no-reply@example.test",
    )
    @patch("buddy.tasks.send_mail", return_value=0)
    def test_transactional_email_task_fails_when_backend_did_not_accept_email(self, send):
        with self.assertRaises(RuntimeError):
            send_transactional_email.apply(
                args=("newbuddy@example.test", "Test email", "Test body")
            ).get()

    @override_settings(
        EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
        DEFAULT_FROM_EMAIL="no-reply@example.test",
    )
    def test_test_email_management_command_sends_through_configured_backend(self):
        output = StringIO()
        call_command("test_email", "recipient@example.test", stdout=output)
        self.assertIn("accepted the test message", output.getvalue())
        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[0].to, ["recipient@example.test"])

    @override_settings(
        EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
        DEFAULT_FROM_EMAIL="no-reply@example.test",
    )
    def test_transactional_email_task_sends_message(self):
        result = send_transactional_email.apply(
            args=("newbuddy@example.test", "Your Klink! verification code", "Code: 123456")
        ).get()

        self.assertEqual(result, 1)
        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[0].subject, "Your Klink! verification code")
        self.assertIn("123456", mail.outbox[0].body)

    def test_favorites_search_follow_and_show_events_from_saved_items(self):
        creator_user = User.objects.create_user(
            username="singer@example.test",
            email="singer@example.test",
            account_type="establishment",
        )
        artist = Establishment.objects.create(
            user=creator_user,
            business_name="The Singer",
            establishment_type="artist",
            contact_email=creator_user.email,
            verification_status="verified",
            social_links={"instagram": "https://instagram.com/the-singer"},
        )
        venue = Venue.objects.create(
            establishment=artist,
            name="The Music Hall",
            kind="concert",
            neighborhood="Nairobi",
            latitude=-1.2864,
            longitude=36.8172,
        )
        event = Event.objects.create(
            establishment=artist,
            venue=venue,
            title="Live set",
            poster_url="https://example.test/poster.jpg",
            ticket_url="https://tickets.example.test/live-set",
            starts_at=timezone.now() + timedelta(days=2),
            ends_at=timezone.now() + timedelta(days=2, hours=3),
            approval_status="approved",
        )

        saved_venue = self.client.post(
            "/api/favorites/", {"kind": "venue", "id": venue.pk}, format="json"
        )
        self.assertEqual(saved_venue.status_code, 201)
        saved_artist = self.client.post(
            "/api/favorites/", {"kind": "artist", "id": artist.pk}, format="json"
        )
        self.assertEqual(saved_artist.status_code, 201)
        saved_event = self.client.post(
            "/api/favorites/", {"kind": "event", "id": event.pk}, format="json"
        )
        self.assertEqual(saved_event.status_code, 201)
        self.assertEqual(Favorite.objects.filter(user=self.user).count(), 3)

        favorites = self.client.get("/api/favorites/")
        self.assertEqual(favorites.status_code, 200)
        self.assertEqual(len(favorites.data["items"]), 3)
        self.assertEqual([item["id"] for item in favorites.data["upcoming_events"]], [event.pk])
        self.assertEqual(favorites.data["upcoming_events"][0]["organizer_social_links"], artist.social_links)
        self.assertEqual(favorites.data["upcoming_events"][0]["fan_count"], 1)

        search = self.client.get("/api/favorites/search/?q=singer")
        self.assertEqual(search.status_code, 200)
        self.assertTrue(any(item["kind"] == "artist" and item["is_favorited"] for item in search.data))
        venue_search = self.client.get("/api/favorites/search/?q=music")
        self.assertTrue(any(item["kind"] == "venue" and item["fan_count"] == 1 for item in venue_search.data))

        self.client.delete(f"/api/favorites/?kind=event&id={event.pk}")
        self.assertFalse(Favorite.objects.filter(user=self.user, event=event).exists())

        self.client.force_authenticate(creator_user)
        dashboard = self.client.get("/api/establishment/dashboard/")
        self.assertEqual(dashboard.data["fan_count"], 1)
        self.assertEqual(dashboard.data["events"][0]["fan_count"], 0)
        self.assertEqual(dashboard.data["social_links"], artist.social_links)
        self.assertEqual(dashboard.data["venues"][0]["fan_count"], 1)

    @override_settings(CELERY_TASK_ALWAYS_EAGER=False)
    @patch("buddy.tasks.send_transactional_email.apply_async")
    def test_artist_and_event_organizer_accounts_use_their_own_sign_in(self, enqueue_email):
        with self.captureOnCommitCallbacks(execute=True):
            registration = self.client.post("/api/establishment/auth/register/", {
                "email": "organizer@example.test",
                "business_name": "Live Nights",
                "establishment_type": "event",
                "password": "SecureAndDifferentPass123!",
                "terms_accepted": True,
                "privacy_acknowledged": True,
            }, format="json")
        self.assertEqual(registration.status_code, 201)
        account = User.objects.get(email="organizer@example.test")
        self.assertEqual(account.account_type, "establishment")
        self.assertEqual(account.establishment.establishment_type, "event")
        enqueue_email.assert_called_once()
        self.assertIn("event organizer application", enqueue_email.call_args.kwargs["args"][1])
        self.assertIn("pending review", enqueue_email.call_args.kwargs["args"][2])

        login = self.client.post("/api/establishment/auth/login/", {
            "email": "organizer@example.test",
            "password": "SecureAndDifferentPass123!",
        }, format="json")
        self.assertEqual(login.status_code, 200)
        self.client.force_authenticate(account)
        dashboard = self.client.get("/api/establishment/dashboard/")
        self.assertEqual(dashboard.data["establishment_type"], "event")

    @override_settings(DEBUG=True)
    def test_registration_requires_both_verification_channels_before_login(self):
        registration = self.client.post("/api/auth/register/", {
            "username": "newbuddy",
            "email": "newbuddy@example.test",
            "phone": "+15551110004",
            "date_of_birth": "1994-01-01",
            "password": "Str0ng!R3dWine123",
            "terms_accepted": True,
            "privacy_acknowledged": True,
        }, format="json")
        self.assertEqual(registration.status_code, 201)
        newcomer = User.objects.get(username="newbuddy")
        self.assertIsNotNone(newcomer.terms_accepted_at)
        self.assertIsNotNone(newcomer.privacy_notice_acknowledged_at)
        self.assertEqual(newcomer.legal_version, "2026-12-12")
        email_code = newcomer.verification_codes.get(channel="email")
        self.assertNotEqual(email_code.code, "000000")
        response = self.client.post("/api/auth/verify/", {
            "username": "newbuddy", "channel": "email", "code": "000000",
        }, format="json")
        self.assertEqual(response.data["fully_verified"], False)
        login = self.client.post("/api/auth/login/", {
            "username": "newbuddy", "password": "Str0ng!R3dWine123",
        }, format="json")
        self.assertEqual(login.status_code, 403)
        response = self.client.post("/api/auth/verify/", {
            "username": "newbuddy", "channel": "phone", "code": "000000",
        }, format="json")
        self.assertEqual(response.data["fully_verified"], True)
        login = self.client.post("/api/auth/login/", {
            "username": "newbuddy", "password": "Str0ng!R3dWine123",
        }, format="json")
        self.assertEqual(login.status_code, 200)

    def test_public_location_is_fuzzed(self):
        self.friend.visibility = "everyone"
        self.friend.save(update_fields=["visibility"])
        Friendship.objects.filter(
            from_user__in=[self.user, self.friend],
            to_user__in=[self.user, self.friend],
        ).delete()
        pin = LocationPin.objects.create(
            user=self.friend, latitude=47.615812, longitude=-122.319712,
            expires_at=timezone.now() + timedelta(hours=1),
        )
        response = self.client.get("/api/location/")
        item = next(row for row in response.data if row["username"] == "bobby")
        self.assertTrue(item["fuzzed"])
        self.assertEqual(item["latitude"], round(pin.latitude, 2))
        self.assertNotEqual(item["latitude"], pin.latitude)

    def test_pin_cannot_be_read_by_non_friend_with_trusted_visibility(self):
        outsider = User.objects.create_user(
            username="outsider", email="outsider@example.test", phone="+15551110003",
            date_of_birth=date(1990, 1, 1),
        )
        LocationPin.objects.create(
            user=self.friend, latitude=47.6158, longitude=-122.3197,
            expires_at=timezone.now() + timedelta(hours=1),
        )
        self.client.force_authenticate(outsider)
        response = self.client.get("/api/location/")
        self.assertEqual(response.data, [])

    def test_expired_pins_are_removed(self):
        LocationPin.objects.create(
            user=self.user, latitude=47.6158, longitude=-122.3197,
            expires_at=timezone.now() - timedelta(minutes=1),
        )
        self.client.get("/api/location/")
        self.assertFalse(LocationPin.objects.filter(user=self.user).exists())

    def test_location_visibility_can_be_disabled(self):
        response = self.client.patch("/api/settings/", {"share_location": False}, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.data["share_location"])

    def test_venue_geofence_rejects_far_away_checkin(self):
        venue = Venue.objects.create(
            name="Test Bar", neighborhood="Downtown", latitude=47.6158,
            longitude=-122.3197, geofence_radius_m=100,
        )
        response = self.client.post("/api/location/", {
            "latitude": 47.6200, "longitude": -122.3197, "venue_id": venue.pk,
        }, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertFalse(LocationPin.objects.filter(user=self.user).exists())

    def test_tap_out_alert_includes_exact_location_for_trusted_contact(self):
        self.user.trusted_users.add(self.friend)
        self.client.force_authenticate(self.user)
        response = self.client.post("/api/safety/", {
            "action": "tap_out", "latitude": 47.6158, "longitude": -122.3197,
        }, format="json")
        self.assertEqual(response.status_code, 201)
        self.client.force_authenticate(self.friend)
        alerts = self.client.get("/api/safety/").data["alerts"]
        self.assertEqual(alerts[0]["latitude"], 47.6158)
        self.assertEqual(alerts[0]["longitude"], -122.3197)

    def test_discovery_only_returns_opted_in_profiles_inside_radius(self):
        Friendship.objects.filter(
            from_user__in=[self.user, self.friend],
            to_user__in=[self.user, self.friend],
        ).delete()
        self.user.open_to_meet = True
        self.user.save(update_fields=["open_to_meet"])
        LocationPin.objects.create(
            user=self.user, latitude=47.6158, longitude=-122.3197,
            expires_at=timezone.now() + timedelta(hours=1),
        )
        self.friend.open_to_meet = True
        self.friend.visibility = "trusted"
        self.friend.save(update_fields=["open_to_meet", "visibility"])
        LocationPin.objects.create(
            user=self.friend, latitude=47.6160, longitude=-122.3199,
            expires_at=timezone.now() + timedelta(hours=1),
        )
        response = self.client.get("/api/discovery/cards/")
        self.assertEqual(response.status_code, 200)
        card = response.data[0]
        self.assertEqual(card["username"], self.friend.username)
        self.assertNotIn("latitude", card)
        self.assertNotIn("longitude", card)

    def test_mutual_likes_create_match(self):
        Friendship.objects.filter(
            from_user__in=[self.user, self.friend],
            to_user__in=[self.user, self.friend],
        ).delete()
        self.user.open_to_meet = True
        self.friend.open_to_meet = True
        self.user.save(update_fields=["open_to_meet"])
        self.friend.save(update_fields=["open_to_meet"])
        LocationPin.objects.create(
            user=self.user, latitude=47.6158, longitude=-122.3197,
            expires_at=timezone.now() + timedelta(hours=1),
        )
        LocationPin.objects.create(
            user=self.friend, latitude=47.6160, longitude=-122.3199,
            expires_at=timezone.now() + timedelta(hours=1),
        )
        first = self.client.post("/api/discovery/cards/", {
            "user_id": self.friend.pk, "direction": "like",
        }, format="json")
        self.assertEqual(first.status_code, 200)
        self.assertFalse(first.data["matched"])
        self.client.force_authenticate(self.friend)
        second = self.client.post("/api/discovery/cards/", {
            "user_id": self.user.pk, "direction": "like",
        }, format="json")
        self.assertTrue(second.data["matched"])
        self.assertEqual(DiscoveryMatch.objects.count(), 1)

    def test_heatmap_hides_cells_below_anonymity_threshold(self):
        for offset in range(2):
            user = User.objects.create_user(
                username=f"crowd{offset}", email=f"crowd{offset}@example.test",
                phone=f"+1555111010{offset}", date_of_birth=date(1990, 1, 1),
            )
            LocationPin.objects.create(
                user=user, latitude=47.6151 + offset * 0.0001,
                longitude=-122.3191, expires_at=timezone.now() + timedelta(hours=1),
            )
        response = self.client.get("/api/heatmap/")
        self.assertEqual(response.data["heat"], [])
        user = User.objects.create_user(
            username="crowd2", email="crowd2@example.test",
            phone="+15551110102", date_of_birth=date(1990, 1, 1),
        )
        LocationPin.objects.create(
            user=user, latitude=47.6152, longitude=-122.3191,
            expires_at=timezone.now() + timedelta(hours=1),
        )
        response = self.client.get("/api/heatmap/")
        self.assertEqual(len(response.data["heat"]), 1)
        self.assertNotIn("count", response.data["heat"][0])

    @patch("buddy.tasks.send_transactional_email.apply_async")
    def test_establishment_requires_admin_verification_before_publishing(self, enqueue_email):
        missing_consent = self.client.post("/api/establishment/auth/register/", {
            "email": "venue@example.test",
            "business_name": "Test Venue",
            "establishment_type": "bar",
            "password": "SecureButDifferentPass123!",
        }, format="json")
        self.assertEqual(missing_consent.status_code, 400)
        self.assertFalse(User.objects.filter(email="venue@example.test").exists())

        registration = self.client.post("/api/establishment/auth/register/", {
            "email": "venue@example.test",
            "business_name": "Test Venue",
            "establishment_type": "bar",
            "password": "SecureButDifferentPass123!",
            "terms_accepted": True,
            "privacy_acknowledged": True,
        }, format="json")
        self.assertEqual(registration.status_code, 201)
        account = User.objects.get(email="venue@example.test")
        self.assertIsNotNone(account.terms_accepted_at)
        self.assertIsNotNone(account.privacy_notice_acknowledged_at)
        self.client.force_authenticate(account)
        rejected = self.client.post("/api/establishment/venues/", {
            "name": "New Bar", "kind": "bar", "neighborhood": "Downtown",
        }, format="json")
        self.assertEqual(rejected.status_code, 400)
        Establishment.objects.filter(user=account).update(verification_status="verified")
        account.refresh_from_db()
        with self.captureOnCommitCallbacks(execute=True):
            created = self.client.post("/api/establishment/venues/", {
                "name": "New Bar", "kind": "bar", "neighborhood": "Downtown",
                "latitude": 47.6158, "longitude": -122.3197,
                "opening_hours": "Daily 4pm–late",
                "reservation_url": "https://example.test/reserve",
                "amenities": ["Outdoor seating", "Parking"],
            }, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertTrue(Venue.objects.get(pk=created.data["id"]).is_featured is False)
        self.assertEqual(created.data["opening_hours"], "Daily 4pm–late")
        self.assertEqual(created.data["amenities"], ["Outdoor seating", "Parking"])
        enqueue_email.assert_called_once()
        self.assertIn("New Bar", enqueue_email.call_args.kwargs["args"][1])
        self.assertIn("now available", enqueue_email.call_args.kwargs["args"][2])

    @patch("buddy.tasks.send_transactional_email.apply_async")
    def test_establishment_admin_review_change_emails_the_business(self, enqueue_email):
        owner = User.objects.create_user(
            username="venueowner", email="owner@example.test", account_type="establishment"
        )
        establishment = Establishment.objects.create(
            user=owner,
            business_name="Test Venue",
            establishment_type="bar",
            contact_email=owner.email,
        )
        reviewer = User.objects.create_superuser(
            username="reviewer", email="reviewer@example.test", password="StrongPassword123!"
        )
        request = RequestFactory().post("/admin/buddy/establishment/")
        request.user = reviewer
        establishment.verification_status = "verified"

        with self.captureOnCommitCallbacks(execute=True):
            admin.site._registry[Establishment].save_model(
                request, establishment, form=None, change=True
            )

        enqueue_email.assert_called_once()
        self.assertIn("verified", enqueue_email.call_args.kwargs["args"][1].lower())
        self.assertIn("publish venues or events", enqueue_email.call_args.kwargs["args"][2])

    def test_live_checkin_is_reflected_per_venue_on_establishment_dashboard(self):
        business_user = User.objects.create_user(
            username="venueowner", email="owner@example.test", phone="+254700000501",
            date_of_birth=date(1990, 1, 1), account_type="establishment",
        )
        establishment = Establishment.objects.create(
            user=business_user,
            business_name="Nairobi Live",
            establishment_type="event",
            contact_email=business_user.email,
            verification_status="verified",
        )
        venue = Venue.objects.create(
            establishment=establishment,
            name="Nairobi Live Concert",
            kind="concert",
            neighborhood="Westlands, Nairobi",
            latitude=-1.286389,
            longitude=36.817223,
        )
        self.client.force_authenticate(business_user)
        checked_in = self.client.post("/api/location/", {
            "latitude": venue.latitude,
            "longitude": venue.longitude,
            "venue_id": venue.pk,
        }, format="json")
        self.assertEqual(checked_in.status_code, 200, checked_in.data)

        dashboard = self.client.get("/api/establishment/dashboard/")
        self.assertEqual(dashboard.data["active_checkins"], 1)
        self.assertEqual(dashboard.data["venues"][0]["live_checkins"], 1)

    def test_heatmap_includes_searchable_listings_without_checkins(self):
        Venue.objects.create(
            name="Afrobeats Live", kind="artist", neighborhood="Nairobi",
            description="Live performance", latitude=-1.286389, longitude=36.817223,
        )
        Venue.objects.create(
            name="Quiet Bar", kind="bar", neighborhood="Nairobi",
            latitude=-1.2921, longitude=36.7875,
        )
        response = self.client.get("/api/heatmap/?q=afrobeats")
        self.assertEqual(response.status_code, 200)
        self.assertEqual([venue["name"] for venue in response.data["venues"]], ["Afrobeats Live"])
        self.assertEqual(response.data["venues"][0]["activity_level"], 0)
        plural_search = self.client.get("/api/heatmap/?q=artists")
        self.assertEqual([venue["name"] for venue in plural_search.data["venues"]], ["Afrobeats Live"])

    def test_user_can_update_profile_details_and_preferences(self):
        response = self.client.patch("/api/profile/", {
            "first_name": "Amina",
            "last_name": "Wanjiku",
            "bio": "Live music fan",
            "preferences": ["Afrobeats", "Concerts"],
            "profile_photo_url": "https://res.cloudinary.com/demo/image/upload/amina.jpg",
        }, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.user.refresh_from_db()
        self.assertEqual(self.user.first_name, "Amina")
        self.assertEqual(self.user.preferences, ["Afrobeats", "Concerts"])
        self.assertEqual(self.user.profile_photo_url, "https://res.cloudinary.com/demo/image/upload/amina.jpg")

    def test_artist_profile_has_bio_and_genre_fields(self):
        artist_user = User.objects.create_user(
            username="artist-account",
            email="artist@example.test",
            account_type="establishment",
        )
        Establishment.objects.create(
            user=artist_user,
            business_name="The Artist",
            establishment_type="artist",
            contact_email=artist_user.email,
        )
        self.client.force_authenticate(artist_user)
        response = self.client.patch("/api/establishment/profile/", {
            "artist_bio": "Live performer and songwriter.",
            "genres": ["Afrobeats", "Amapiano"],
        }, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["artist_bio"], "Live performer and songwriter.")
        self.assertEqual(response.data["genres"], ["Afrobeats", "Amapiano"])

    def test_mutual_crew_profile_includes_visible_location_and_photos(self):
        from .models import UserPhoto

        self.friend.visibility = "friends"
        self.friend.save(update_fields=["visibility"])
        pin = LocationPin.objects.create(
            user=self.friend,
            latitude=-1.286389,
            longitude=36.817223,
            expires_at=timezone.now() + timedelta(hours=1),
        )
        UserPhoto.objects.create(
            user=self.friend,
            image_url="https://res.cloudinary.com/demo/image/upload/crew.jpg",
        )
        response = self.client.get(f"/api/members/{self.friend.pk}/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["location"]["latitude"], pin.latitude)
        self.assertEqual(len(response.data["photos"]), 1)
        outsider = User.objects.create_user(
            username="profileoutsider",
            email="profileoutsider@example.test",
            phone="+15551110008",
            date_of_birth=date(1990, 1, 1),
        )
        self.client.force_authenticate(outsider)
        denied = self.client.get(f"/api/members/{self.friend.pk}/")
        self.assertEqual(denied.status_code, 403)

    def test_user_can_post_a_photo_for_visible_member_gallery(self):
        created = self.client.post(
            "/api/photos/",
            {"image_url": "https://res.cloudinary.com/demo/image/upload/night.jpg"},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.data)
        self.friend.visibility = "friends"
        self.friend.save(update_fields=["visibility"])
        self.client.force_authenticate(self.friend)
        profile = self.client.get(f"/api/members/{self.user.pk}/")
        self.assertEqual(profile.status_code, 200)
        self.assertEqual(profile.data["photos"][0]["image_url"], created.data["image_url"])

    def test_night_out_photos_are_visible_to_crew_and_expire_after_24_hours(self):
        outing = Outing.objects.create(
            host=self.user,
            title="Tonight with friends",
            ends_at=timezone.now() + timedelta(hours=2),
        )
        outing.members.add(self.user)
        created = self.client.post(
            "/api/night-out-photos/",
            {
                "outing_id": outing.pk,
                "image_url": "https://res.cloudinary.com/demo/image/upload/temporary.jpg",
            },
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(NightOutPhoto.objects.count(), 1)

        self.client.force_authenticate(self.friend)
        crew_stories = self.client.get(f"/api/night-out-photos/?user_id={self.user.pk}")
        self.assertEqual(crew_stories.status_code, 200)
        self.assertEqual(crew_stories.data[0]["id"], created.data["id"])

        outsider = User.objects.create_user(
            username="storyoutsider",
            email="storyoutsider@example.test",
            phone="+15551110009",
            date_of_birth=date(1990, 1, 1),
            email_verified=True,
            phone_verified=True,
        )
        self.client.force_authenticate(outsider)
        denied = self.client.get(f"/api/night-out-photos/?user_id={self.user.pk}")
        self.assertEqual(denied.status_code, 403)

        outing.is_active = False
        outing.save(update_fields=["is_active"])
        self.client.force_authenticate(self.friend)
        ended = self.client.get(f"/api/night-out-photos/?user_id={self.user.pk}")
        self.assertEqual(ended.status_code, 200)
        self.assertEqual([photo["id"] for photo in ended.data], [created.data["id"]])

        NightOutPhoto.objects.filter(pk=created.data["id"]).update(
            created_at=timezone.now() - timedelta(hours=25)
        )
        expired = self.client.get(f"/api/night-out-photos/?user_id={self.user.pk}")
        self.assertEqual(expired.data, [])

    def test_photos_can_be_posted_without_night_out_and_added_to_discover(self):
        from .models import DiscoveryBlock

        self.user.open_to_meet = True
        self.user.save(update_fields=["open_to_meet"])
        owner_pin = LocationPin.objects.create(
            user=self.user,
            latitude=-1.2864,
            longitude=36.8172,
            expires_at=timezone.now() + timedelta(hours=1),
        )
        discoverer = User.objects.create_user(
            username="nearbyviewer",
            email="nearbyviewer@example.test",
            phone="+15551110010",
            date_of_birth=date(1990, 1, 1),
            email_verified=True,
            phone_verified=True,
            open_to_meet=True,
        )
        LocationPin.objects.create(
            user=discoverer,
            latitude=owner_pin.latitude + 0.001,
            longitude=owner_pin.longitude,
            expires_at=timezone.now() + timedelta(hours=1),
        )
        posted = self.client.post(
            "/api/night-out-photos/",
            {
                "image_url": "https://res.cloudinary.com/demo/image/upload/discover.jpg",
                "use_for_discover": True,
            },
            format="json",
        )
        self.assertEqual(posted.status_code, 201, posted.data)
        self.assertIsNone(NightOutPhoto.objects.get(pk=posted.data["id"]).outing)
        self.assertTrue(posted.data["use_for_discover"])

        self.client.force_authenticate(discoverer)
        stories = self.client.get(f"/api/night-out-photos/?user_id={self.user.pk}")
        self.assertEqual(stories.status_code, 200)
        self.assertEqual(len(stories.data), 1)
        self.client.force_authenticate(self.user)
        toggled = self.client.patch("/api/night-out-photos/", {
            "photo_id": posted.data["id"],
            "use_for_discover": False,
        }, format="json")
        self.assertEqual(toggled.status_code, 200, toggled.data)
        self.assertFalse(toggled.data["use_for_discover"])

        self.client.force_authenticate(discoverer)
        cards = self.client.get("/api/discovery/cards/")
        self.assertEqual(cards.status_code, 200, cards.data)
        owner_card = next(card for card in cards.data if card["user_id"] == self.user.pk)
        self.assertEqual(owner_card["discover_photos"], [])

        DiscoveryBlock.objects.create(blocker=discoverer, blocked=self.user)
        denied = self.client.get(f"/api/night-out-photos/?user_id={self.user.pk}")
        self.assertEqual(denied.status_code, 403)

    def test_mutual_crew_can_create_persistent_direct_chat(self):
        conversation = self.client.post(
            "/api/conversations/",
            {"chat_type": "direct", "user_id": self.friend.pk},
            format="json",
        )
        self.assertEqual(conversation.status_code, 200, conversation.data)
        sent = self.client.post(
            f"/api/conversations/{conversation.data['id']}/messages/",
            {"body": "See you tonight"},
            format="json",
        )
        self.assertEqual(sent.status_code, 201, sent.data)
        history = self.client.get(
            f"/api/conversations/{conversation.data['id']}/messages/"
        )
        self.assertEqual([message["body"] for message in history.data], ["See you tonight"])
        inbox = self.client.get("/api/conversations/")
        self.assertEqual(inbox.data[0]["last_message"]["body"], "See you tonight")

    def test_direct_chat_requires_mutual_crew_or_discovery_match(self):
        stranger = User.objects.create_user(
            username="stranger",
            email="stranger@example.test",
            phone="+15551110006",
            date_of_birth=date(1990, 1, 1),
        )
        denied = self.client.post(
            "/api/conversations/",
            {"chat_type": "direct", "user_id": stranger.pk},
            format="json",
        )
        self.assertEqual(denied.status_code, 403)
        first, second = sorted([self.user, stranger], key=lambda user: user.pk)
        DiscoveryMatch.objects.create(user_one=first, user_two=second)
        allowed = self.client.post(
            "/api/conversations/",
            {"chat_type": "direct", "user_id": stranger.pk},
            format="json",
        )
        self.assertEqual(allowed.status_code, 200, allowed.data)

    def test_group_chat_is_limited_to_mutual_crew_and_persists_messages(self):
        second_friend = User.objects.create_user(
            username="cathy",
            email="cathy@example.test",
            phone="+15551110007",
            date_of_birth=date(1990, 1, 1),
        )
        Friendship.objects.create(from_user=self.user, to_user=second_friend)
        Friendship.objects.create(from_user=second_friend, to_user=self.user)
        created = self.client.post(
            "/api/conversations/",
            {
                "chat_type": "group",
                "title": "Friday plans",
                "participant_ids": [self.friend.pk, second_friend.pk],
            },
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.data)
        sent = self.client.post(
            f"/api/conversations/{created.data['id']}/messages/",
            {"body": "Meet at eight"},
            format="json",
        )
        self.assertEqual(sent.status_code, 201)
        self.client.force_authenticate(self.friend)
        received = self.client.get(
            f"/api/conversations/{created.data['id']}/messages/"
        )
        self.assertEqual(received.data[0]["body"], "Meet at eight")

    def test_user_can_set_a_custom_drink_status(self):
        response = self.client.patch("/api/status/", {
            "current_drink": "Passion fruit and ginger soda",
        }, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["current_drink"], "Passion fruit and ginger soda")

    @override_settings(
        CLOUDINARY_CLOUD_NAME="demo-cloud",
        CLOUDINARY_API_KEY="demo-key",
        CLOUDINARY_API_SECRET="test-signing-secret",
    )
    def test_cloudinary_signature_is_server_generated(self):
        import hashlib

        response = self.client.post("/api/media/signature/", {
            "kind": "profile",
            "resource_type": "image",
        }, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["cloud_name"], "demo-cloud")
        self.assertNotIn("api_secret", response.data)
        params = {
            "folder": response.data["folder"],
            "public_id": response.data["public_id"],
            "timestamp": response.data["timestamp"],
        }
        payload = "&".join(f"{key}={params[key]}" for key in sorted(params))
        expected = hashlib.sha1(f"{payload}test-signing-secret".encode()).hexdigest()
        self.assertEqual(response.data["signature"], expected)
        photo_signature = self.client.post("/api/media/signature/", {
            "kind": "user_photo",
            "resource_type": "image",
        }, format="json")
        self.assertEqual(photo_signature.status_code, 200, photo_signature.data)

    @override_settings(
        CLOUDINARY_CLOUD_NAME="",
        CLOUDINARY_API_KEY="",
        CLOUDINARY_API_SECRET="",
    )
    def test_cloudinary_upload_requires_server_configuration(self):
        response = self.client.post("/api/media/signature/", {
            "kind": "profile",
            "resource_type": "image",
        }, format="json")
        self.assertEqual(response.status_code, 503)

    def test_personal_accounts_cannot_request_establishment_media_signatures(self):
        response = self.client.post("/api/media/signature/", {
            "kind": "venue",
            "resource_type": "image",
        }, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertIn("establishment", str(response.data).lower())

    def test_websocket_ticket_is_short_lived_and_one_use(self):
        from .models import WebSocketTicket
        import hashlib

        response = self.client.post("/api/realtime/ticket/", {}, format="json")
        self.assertEqual(response.status_code, 201)
        stored = WebSocketTicket.objects.get(user=self.user)
        self.assertEqual(stored.token_hash, hashlib.sha256(response.data["ticket"].encode()).hexdigest())
        self.assertGreater(stored.expires_at, timezone.now())


class EventWorkflowTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.user = User.objects.create_user(
            username="eventfan", email="eventfan@example.test", phone="+15551110201",
            date_of_birth=date(1990, 1, 1),
        )
        self.owner = User.objects.create_user(
            username="artist", email="artist@example.test", phone="+15551110202",
            date_of_birth=date(1990, 1, 1), account_type="establishment",
        )
        self.establishment = Establishment.objects.create(
            user=self.owner,
            business_name="Klink Live",
            establishment_type="artist",
            contact_email=self.owner.email,
        )
        self.venue = Venue.objects.create(
            establishment=self.establishment,
            name="The Stage",
            kind="artist",
            neighborhood="Westlands",
            latitude=-1.2676,
            longitude=36.8108,
        )
        self.client.force_authenticate(self.owner)
        self.event_data = {
            "title": "Klink Live Session",
            "description": "Live music and DJs",
            "venue": self.venue.pk,
            "poster_url": "https://example.test/poster.png",
            "ticket_url": "https://tickets.example.test/klink-live",
            "starts_at": (timezone.now() + timedelta(days=2)).isoformat(),
            "ends_at": (timezone.now() + timedelta(days=2, hours=4)).isoformat(),
        }

    @patch("buddy.tasks.send_transactional_email.apply_async")
    def test_event_requires_verified_owner_and_admin_approval_before_search(self, enqueue_email):
        rejected = self.client.post(
            "/api/establishment/events/", self.event_data, format="json"
        )
        self.assertEqual(rejected.status_code, 400)

        self.establishment.verification_status = "verified"
        self.establishment.save(update_fields=["verification_status"])
        with self.captureOnCommitCallbacks(execute=True):
            created = self.client.post(
                "/api/establishment/events/", self.event_data, format="json"
            )
        self.assertEqual(created.status_code, 201, created.data)
        event = Event.objects.get(pk=created.data["id"])
        self.assertEqual(event.approval_status, "pending")
        self.assertEqual(self.client.get("/api/events/?q=Klink").data, [])

        superadmin = User.objects.create_superuser(
            username="superadmin",
            email="superadmin@example.test",
            password="AdminPassword123!",
            phone="+15551110203",
            date_of_birth=date(1980, 1, 1),
        )
        staff_user = User.objects.create_user(
            username="staff",
            email="staff@example.test",
            password="StaffPassword123!",
            phone="+15551110205",
            date_of_birth=date(1985, 1, 1),
            is_staff=True,
        )
        staff_request = RequestFactory().get("/admin/")
        staff_request.user = staff_user
        self.assertFalse(admin.site._registry[Event].has_change_permission(staff_request))
        self.assertFalse(admin.site._registry[Establishment].has_change_permission(staff_request))
        request = RequestFactory().post("/admin/buddy/event/")
        request.user = superadmin
        event_admin = admin.site._registry[Event]
        self.assertTrue(event_admin.has_change_permission(request))
        with self.captureOnCommitCallbacks(execute=True):
            with patch.object(event_admin, "message_user"):
                event_admin.approve_selected(request, Event.objects.filter(pk=event.pk))
        event.refresh_from_db()
        self.assertEqual(event.approval_status, "approved")
        self.assertEqual(event.reviewed_by, superadmin)
        self.assertEqual(enqueue_email.call_count, 2)
        subjects = [call.kwargs["args"][1] for call in enqueue_email.call_args_list]
        self.assertTrue(any("We received your Klink! event" in subject for subject in subjects))
        self.assertTrue(any("Your Klink! event review" in subject for subject in subjects))

        searchable = self.client.get("/api/events/?q=Klink")
        self.assertEqual(searchable.status_code, 200)
        self.assertEqual([item["id"] for item in searchable.data], [event.pk])
        self.assertEqual(
            EngagementEvent.objects.filter(event_type="event_search", user=self.owner).count(),
            2,
        )

        self.client.force_authenticate(self.user)
        not_live = self.client.get("/api/heatmap/")
        self.assertEqual(not_live.data["map_events"], [])
        now = timezone.now()
        event.starts_at = now - timedelta(hours=1)
        event.ends_at = now + timedelta(hours=1)
        event.save(update_fields=["starts_at", "ends_at"])
        live = self.client.get("/api/heatmap/")
        self.assertEqual([item["event_id"] for item in live.data["map_events"]], [event.pk])

        details = self.client.post(
            f"/api/events/{event.pk}/engagement/", {"action": "view"}, format="json"
        )
        tickets = self.client.post(
            f"/api/events/{event.pk}/engagement/",
            {"action": "ticket_click"},
            format="json",
        )
        self.assertEqual(details.status_code, 200)
        self.assertEqual(tickets.data["ticket_url"], self.event_data["ticket_url"])
        self.assertEqual(
            set(EngagementEvent.objects.filter(event=event).values_list("event_type", flat=True)),
            {"event_view", "ticket_click"},
        )

    @patch("buddy.tasks.send_transactional_email.apply_async")
    def test_rejecting_event_emails_organizer(self, enqueue_email):
        event = Event.objects.create(
            establishment=self.establishment,
            venue=self.venue,
            title="Pending event",
            poster_url="https://example.test/poster.png",
            ticket_url="https://tickets.example.test/pending-event",
            starts_at=timezone.now() + timedelta(days=2),
            ends_at=timezone.now() + timedelta(days=2, hours=3),
        )
        reviewer = User.objects.create_superuser(
            username="reviewer", email="reviewer@example.test", password="StrongPassword123!"
        )
        request = RequestFactory().post("/admin/buddy/event/")
        request.user = reviewer
        event_admin = admin.site._registry[Event]

        with self.captureOnCommitCallbacks(execute=True):
            with patch.object(event_admin, "message_user"):
                event_admin.reject_selected(request, Event.objects.filter(pk=event.pk))

        event.refresh_from_db()
        self.assertEqual(event.approval_status, "rejected")
        enqueue_email.assert_called_once()
        self.assertIn("not approved", enqueue_email.call_args.kwargs["args"][2])

    def test_user_can_mark_and_unmark_an_approved_event_on_the_calendar(self):
        self.client.force_authenticate(self.owner)
        with self.captureOnCommitCallbacks(execute=True):
            created = self.client.post(
                "/api/establishment/events/",
                self.event_data,
                format="json",
            )
        self.assertEqual(created.status_code, 400)
        self.establishment.verification_status = "verified"
        self.establishment.save(update_fields=["verification_status"])
        created = self.client.post(
            "/api/establishment/events/",
            self.event_data,
            format="json",
        )
        event = Event.objects.get(pk=created.data["id"])
        event.approval_status = "approved"
        event.save(update_fields=["approval_status"])

        self.client.force_authenticate(self.user)
        marked = self.client.post(
            "/api/event-calendar/",
            {"event_id": event.pk},
            format="json",
        )
        self.assertEqual(marked.status_code, 201, marked.data)
        self.assertEqual([item["id"] for item in self.client.get("/api/event-calendar/").data], [event.pk])
        repeated = self.client.post(
            "/api/event-calendar/",
            {"event_id": event.pk},
            format="json",
        )
        self.assertEqual(repeated.status_code, 200)

        removed = self.client.delete(f"/api/event-calendar/?event_id={event.pk}")
        self.assertEqual(removed.status_code, 204)
        self.assertEqual(self.client.get("/api/event-calendar/").data, [])

    def test_event_pin_can_be_separate_from_selected_venue(self):
        self.establishment.verification_status = "verified"
        self.establishment.save(update_fields=["verification_status"])
        event_data = {
            **self.event_data,
            "latitude": -1.3001,
            "longitude": 36.8002,
        }
        created = self.client.post(
            "/api/establishment/events/",
            event_data,
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["latitude"], -1.3001)
        self.assertEqual(created.data["longitude"], 36.8002)
        event = Event.objects.get(pk=created.data["id"])
        event.approval_status = "approved"
        event.starts_at = timezone.now() + timedelta(hours=1)
        event.ends_at = event.starts_at + timedelta(hours=3)
        event.save(update_fields=["approval_status", "starts_at", "ends_at"])

        self.client.force_authenticate(self.user)
        map_data = self.client.get("/api/heatmap/")
        mapped_event = next(item for item in map_data.data["map_events"] if item["event_id"] == event.pk)
        self.assertEqual(mapped_event["latitude"], -1.3001)
        self.assertEqual(mapped_event["longitude"], 36.8002)

    @override_settings(CELERY_TASK_ALWAYS_EAGER=False)
    @patch("buddy.tasks.send_transactional_email.apply_async")
    def test_owner_can_edit_event_details_and_poster_and_changes_require_approval(self, enqueue_email):
        self.establishment.verification_status = "verified"
        self.establishment.save(update_fields=["verification_status"])
        with self.captureOnCommitCallbacks(execute=True):
            created = self.client.post(
                "/api/establishment/events/",
                self.event_data,
                format="json",
            )
        self.assertEqual(created.status_code, 201, created.data)
        event = Event.objects.get(pk=created.data["id"])
        event.approval_status = "approved"
        event.save(update_fields=["approval_status"])

        with self.captureOnCommitCallbacks(execute=True):
            updated = self.client.patch(
                f"/api/establishment/events/{event.pk}/",
                {
                    "title": "Updated Klink Live Session",
                    "poster_url": "https://example.test/updated-poster.png",
                },
                format="json",
            )
        self.assertEqual(updated.status_code, 200, updated.data)
        event.refresh_from_db()
        self.assertEqual(event.title, "Updated Klink Live Session")
        self.assertEqual(event.poster_url, "https://example.test/updated-poster.png")
        self.assertEqual(event.approval_status, "pending")
        self.assertIsNone(event.reviewed_at)
        self.assertIsNone(event.reviewed_by)
        self.assertEqual(enqueue_email.call_count, 2)
        self.assertIn("awaiting review", enqueue_email.call_args_list[1].kwargs["args"][1])

        foreign_owner = User.objects.create_user(
            username="foreignorganizer",
            email="foreignorganizer@example.test",
            phone="+15551110206",
            date_of_birth=date(1990, 1, 1),
            account_type="establishment",
        )
        Establishment.objects.create(
            user=foreign_owner,
            business_name="Other Organizer",
            establishment_type="event",
            contact_email=foreign_owner.email,
            verification_status="verified",
        )
        self.client.force_authenticate(foreign_owner)
        denied = self.client.patch(
            f"/api/establishment/events/{event.pk}/",
            {"title": "Not yours"},
            format="json",
        )
        self.assertEqual(denied.status_code, 404)

    def test_owner_can_edit_active_event_without_changing_its_past_start(self):
        self.establishment.verification_status = "verified"
        self.establishment.save(update_fields=["verification_status"])
        event = Event.objects.create(
            establishment=self.establishment,
            venue=self.venue,
            title=self.event_data["title"],
            description=self.event_data["description"],
            poster_url=self.event_data["poster_url"],
            ticket_url=self.event_data["ticket_url"],
            starts_at=timezone.now() - timedelta(hours=1),
            ends_at=timezone.now() + timedelta(hours=1),
            approval_status="approved",
        )
        updated = self.client.patch(
            f"/api/establishment/events/{event.pk}/",
            {"description": "Updated details during the event"},
            format="json",
        )
        self.assertEqual(updated.status_code, 200, updated.data)
        self.assertEqual(updated.data["approval_status"], "pending")

    def test_admin_dashboard_renders_six_engagement_charts(self):
        superadmin = User.objects.create_superuser(
            username="dashboardadmin",
            email="dashboardadmin@example.test",
            password="AdminPassword123!",
            phone="+15551110204",
            date_of_birth=date(1980, 1, 1),
        )
        self.client.force_login(superadmin)
        response = self.client.get("/admin/")
        self.assertEqual(response.status_code, 200)
        self.assertContains(response, "Klink! engagement overview")
        self.assertContains(response, "Event ticket funnel")
        self.assertContains(response, "Registered users")
        self.assertContains(response, "Establishments awaiting review")
        self.assertEqual(response.context["engagement_charts"].__len__(), 6)
