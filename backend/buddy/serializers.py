from datetime import date
import re
from urllib.parse import urlparse

from django.contrib.auth.password_validation import validate_password
from rest_framework import serializers
from django.utils import timezone

from .models import Event, Establishment, LocationPin, Outing, SafetyAlert, User, Venue


LEGAL_DOCUMENT_VERSION = "2026-12-12"


def is_18_or_older(birth_date):
    today = date.today()
    return (today.year - birth_date.year - ((today.month, today.day) < (birth_date.month, birth_date.day))) >= 18


class RegisterSerializer(serializers.Serializer):
    username = serializers.CharField(max_length=150)
    email = serializers.EmailField()
    phone = serializers.CharField(max_length=32)
    date_of_birth = serializers.DateField()
    password = serializers.CharField(write_only=True, trim_whitespace=False)
    terms_accepted = serializers.BooleanField(write_only=True)
    privacy_acknowledged = serializers.BooleanField(write_only=True)

    def validate_date_of_birth(self, value):
        if not is_18_or_older(value):
            raise serializers.ValidationError("Klink! is for adults 18 and over.")
        return value

    def validate_phone(self, value):
        if not re.fullmatch(r"\+[1-9]\d{7,14}", value):
            raise serializers.ValidationError("Enter an international phone number, such as +254712345678.")
        return value

    def validate_password(self, value):
        validate_password(value)
        return value

    def validate_terms_accepted(self, value):
        if not value:
            raise serializers.ValidationError("You must accept the Terms of Service to create an account.")
        return value

    def validate_privacy_acknowledged(self, value):
        if not value:
            raise serializers.ValidationError("You must acknowledge the Data Privacy Notice to create an account.")
        return value

    def validate(self, attrs):
        from .models import User

        if User.objects.filter(username__iexact=attrs["username"]).exists():
            raise serializers.ValidationError({"username": "This username is already taken."})
        if User.objects.filter(email__iexact=attrs["email"]).exists():
            raise serializers.ValidationError({"email": "An account with this email already exists."})
        if User.objects.filter(phone=attrs["phone"]).exists():
            raise serializers.ValidationError({"phone": "An account with this phone number already exists."})
        return attrs


class VenueSerializer(serializers.ModelSerializer):
    fan_count = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = Venue
        fields = [
            "id", "name", "kind", "neighborhood", "address", "description", "image_url", "media_urls",
            "opening_hours", "reservation_url", "amenities", "vibe",
            "crowd_level", "trending_drink", "latitude", "longitude", "is_partner",
            "partner_offer", "is_featured", "event_starts_at", "event_ends_at", "fan_count",
        ]


class EstablishmentVenueSerializer(serializers.ModelSerializer):
    live_checkins = serializers.IntegerField(read_only=True, default=0)
    fan_count = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = Venue
        fields = [
            "id", "name", "kind", "neighborhood", "address", "description", "image_url", "media_urls",
            "opening_hours", "reservation_url", "amenities", "vibe",
            "crowd_level", "trending_drink", "latitude", "longitude", "geofence_radius_m",
            "is_active", "is_featured", "is_partner", "partner_offer",
            "event_starts_at", "event_ends_at", "live_checkins", "fan_count",
        ]
        read_only_fields = ["id", "is_partner", "live_checkins"]

    def validate(self, attrs):
        amenities = attrs.get("amenities", getattr(self.instance, "amenities", []))
        if not isinstance(amenities, list) or len(amenities) > 30:
            raise serializers.ValidationError({"amenities": "Provide up to 30 venue amenities."})
        if any(not isinstance(item, str) or not item.strip() or len(item) > 80 for item in amenities):
            raise serializers.ValidationError({"amenities": "Each amenity must be 1 to 80 characters."})
        attrs["amenities"] = [item.strip() for item in amenities]
        latitude = attrs.get("latitude", getattr(self.instance, "latitude", None))
        longitude = attrs.get("longitude", getattr(self.instance, "longitude", None))
        if (latitude is None) != (longitude is None):
            raise serializers.ValidationError("Latitude and longitude must be provided together.")
        if latitude is not None and not -90 <= latitude <= 90:
            raise serializers.ValidationError({"latitude": "Latitude must be between -90 and 90."})
        if longitude is not None and not -180 <= longitude <= 180:
            raise serializers.ValidationError({"longitude": "Longitude must be between -180 and 180."})
        starts_at = attrs.get("event_starts_at", getattr(self.instance, "event_starts_at", None))
        ends_at = attrs.get("event_ends_at", getattr(self.instance, "event_ends_at", None))
        if starts_at and ends_at and ends_at <= starts_at:
            raise serializers.ValidationError({"event_ends_at": "An event must end after it starts."})
        return attrs


class EventSerializer(serializers.ModelSerializer):
    venue_name = serializers.CharField(source="venue.name", read_only=True)
    neighborhood = serializers.CharField(source="venue.neighborhood", read_only=True)
    address = serializers.CharField(source="venue.address", read_only=True)
    latitude = serializers.FloatField(required=False, allow_null=True)
    longitude = serializers.FloatField(required=False, allow_null=True)
    organizer_name = serializers.CharField(source="establishment.business_name", read_only=True)
    organizer_social_links = serializers.JSONField(source="establishment.social_links", read_only=True)
    fan_count = serializers.SerializerMethodField()

    class Meta:
        model = Event
        fields = [
            "id", "title", "description", "venue", "venue_name", "neighborhood", "address",
            "latitude", "longitude", "organizer_name", "poster_url", "ticket_url",
            "organizer_social_links", "fan_count", "starts_at", "ends_at", "approval_status", "created_at",
        ]
        read_only_fields = ["id", "approval_status", "created_at"]

    def validate_venue(self, venue):
        establishment = self.context.get("establishment")
        if not establishment or venue.establishment_id != establishment.pk:
            raise serializers.ValidationError("Choose one of your own venue listings.")
        if not venue.is_active:
            raise serializers.ValidationError("Events can only use an active venue listing.")
        return venue

    def validate(self, attrs):
        latitude = attrs.get("latitude", getattr(self.instance, "latitude", None))
        longitude = attrs.get("longitude", getattr(self.instance, "longitude", None))
        if (latitude is None) != (longitude is None):
            raise serializers.ValidationError("Latitude and longitude must be provided together.")
        if latitude is not None and not -90 <= latitude <= 90:
            raise serializers.ValidationError({"latitude": "Latitude must be between -90 and 90."})
        if longitude is not None and not -180 <= longitude <= 180:
            raise serializers.ValidationError({"longitude": "Longitude must be between -180 and 180."})
        starts_at = attrs.get("starts_at", getattr(self.instance, "starts_at", None))
        ends_at = attrs.get("ends_at", getattr(self.instance, "ends_at", None))
        if starts_at and starts_at <= timezone.now() and (
            self.instance is None or starts_at != self.instance.starts_at
        ):
            raise serializers.ValidationError({"starts_at": "Choose a future event date and time."})
        if starts_at and ends_at and ends_at <= starts_at:
            raise serializers.ValidationError({"ends_at": "An event must end after it starts."})
        return attrs

    def get_fan_count(self, obj):
        return obj.favorites.count()

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if instance.latitude is None:
            data["latitude"] = instance.venue.latitude
        if instance.longitude is None:
            data["longitude"] = instance.venue.longitude
        return data


class UserProfileSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = [
            "username", "email", "date_of_birth", "first_name", "last_name",
            "phone", "bio", "preferences", "profile_photo_url",
        ]
        read_only_fields = ["username", "email", "date_of_birth", "phone"]

    def validate_preferences(self, value):
        if not isinstance(value, list) or len(value) > 20:
            raise serializers.ValidationError("Provide up to 20 preferences.")
        if any(not isinstance(item, str) or not item.strip() or len(item) > 80 for item in value):
            raise serializers.ValidationError("Each preference must be 1 to 80 characters.")
        return [item.strip() for item in value]


class EstablishmentProfileSerializer(serializers.ModelSerializer):
    class Meta:
        model = Establishment
        fields = [
            "business_name", "establishment_type", "contact_email", "contact_phone",
            "website", "logo_url", "social_links", "artist_bio", "genres",
        ]
        read_only_fields = ["establishment_type", "contact_email"]

    def validate_social_links(self, value):
        allowed = {"instagram", "facebook", "tiktok", "youtube", "x"}
        if not isinstance(value, dict) or set(value) - allowed:
            raise serializers.ValidationError("Provide social links for Instagram, Facebook, TikTok, YouTube, or X.")
        cleaned = {}
        for name, url in value.items():
            if not isinstance(url, str):
                raise serializers.ValidationError({name: "Enter a valid http or https URL."})
            url = url.strip()
            if url:
                parsed = urlparse(url)
                if parsed.scheme not in {"http", "https"} or not parsed.netloc:
                    raise serializers.ValidationError({name: "Enter a valid http or https URL."})
                cleaned[name] = url
        return cleaned

    def validate_genres(self, value):
        if not isinstance(value, list) or len(value) > 20:
            raise serializers.ValidationError("Provide up to 20 genres or performance styles.")
        if any(not isinstance(item, str) or not item.strip() or len(item) > 60 for item in value):
            raise serializers.ValidationError("Each genre or style must be 1 to 60 characters.")
        return [item.strip() for item in value]


class LocationPinSerializer(serializers.ModelSerializer):
    username = serializers.CharField(source="user.username", read_only=True)
    drink = serializers.CharField(source="user.current_drink", read_only=True)
    venue_name = serializers.CharField(source="venue.name", read_only=True, default=None)
    neighborhood = serializers.CharField(source="venue.neighborhood", read_only=True, default=None)
    fuzzed = serializers.BooleanField(read_only=True, default=False)

    class Meta:
        model = LocationPin
        fields = ["username", "latitude", "longitude", "venue_name", "neighborhood", "drink", "expires_at", "fuzzed"]


class OutingSerializer(serializers.ModelSerializer):
    venue_name = serializers.CharField(source="venue.name", read_only=True, default=None)
    host_name = serializers.CharField(source="host.username", read_only=True)
    member_names = serializers.SerializerMethodField()
    is_member = serializers.SerializerMethodField()

    class Meta:
        model = Outing
        fields = ["id", "title", "venue", "venue_name", "host_name", "member_names", "is_member", "ends_at"]

    def get_member_names(self, obj):
        return list(obj.members.values_list("username", flat=True))

    def get_is_member(self, obj):
        request = self.context.get("request")
        return bool(request and obj.members.filter(pk=request.user.pk).exists())


class SafetyAlertSerializer(serializers.ModelSerializer):
    sender = serializers.CharField(source="user.username", read_only=True)

    class Meta:
        model = SafetyAlert
        fields = ["id", "sender", "message", "latitude", "longitude", "created_at"]
