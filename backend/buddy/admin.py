from django.contrib import admin
from django.contrib.auth.admin import UserAdmin as DjangoUserAdmin
from django.db import transaction
from django.utils import timezone
from unfold.admin import ModelAdmin as UnfoldModelAdmin

from .models import (
    DiscoveryBlock,
    DiscoveryMatch,
    DiscoverySwipe,
    EngagementEvent,
    Event,
    Establishment,
    Friendship,
    LocationPin,
    Outing,
    SafetyAlert,
    SafetyCheckIn,
    User,
    Venue,
    VerificationCode,
    VoucherClaim,
    WebSocketTicket,
)
from .tasks import queue_transactional_email


@admin.register(User)
class UserAdmin(DjangoUserAdmin, UnfoldModelAdmin):
    readonly_fields = ("terms_accepted_at", "privacy_notice_acknowledged_at", "legal_version")
    fieldsets = DjangoUserAdmin.fieldsets + (
        ("Klink!", {"fields": (
            "phone", "date_of_birth", "email_verified", "phone_verified",
            "visibility", "pin_duration_hours", "share_location", "current_drink",
            "bio", "profile_photo_url", "preferences", "trusted_users",
            "terms_accepted_at", "privacy_notice_acknowledged_at", "legal_version",
        )}),
    )
    list_display = ("username", "email", "phone", "email_verified", "phone_verified", "is_staff")


class SuperadminOnlyAdmin(UnfoldModelAdmin):
    def has_module_permission(self, request):
        return request.user.is_superuser

    def has_view_permission(self, request, obj=None):
        return request.user.is_superuser

    def has_add_permission(self, request):
        return request.user.is_superuser

    def has_change_permission(self, request, obj=None):
        return request.user.is_superuser

    def has_delete_permission(self, request, obj=None):
        return request.user.is_superuser


@admin.register(Establishment)
class EstablishmentAdmin(SuperadminOnlyAdmin):
    list_display = ("business_name", "establishment_type", "verification_status", "created_at")
    list_filter = ("verification_status", "establishment_type")
    search_fields = ("business_name", "contact_email")

    def save_model(self, request, obj, form, change):
        previous_status = None
        if change:
            previous_status = Establishment.objects.filter(pk=obj.pk).values_list(
                "verification_status", flat=True
            ).first()
        super().save_model(request, obj, form, change)
        if previous_status and previous_status != obj.verification_status:
            status_label = obj.get_verification_status_display()
            queue_transactional_email(
                obj.contact_email,
                f"Your Klink! account review: {status_label}",
                (
                    f"Hi {obj.business_name},\n\n"
                    f"The review status of your Klink! account is now {status_label.lower()}.\n"
                    + (
                        "You can now sign in and publish venues or events from your dashboard."
                        if obj.verification_status == "verified"
                        else "Please sign in to the app for details or contact the Klink! team if you need help."
                    )
                ),
            )


@admin.register(Event)
class EventAdmin(SuperadminOnlyAdmin):
    list_display = ("title", "organizer", "venue", "starts_at", "approval_status", "created_at")
    list_filter = ("approval_status", "starts_at", "establishment__establishment_type")
    search_fields = ("title", "description", "establishment__business_name", "venue__name")
    readonly_fields = ("created_at", "updated_at", "reviewed_at", "reviewed_by")
    actions = ("approve_selected", "reject_selected")

    @admin.display(description="Organizer")
    def organizer(self, event):
        return event.establishment.business_name

    def _notify_reviewed(self, events, approved):
        status_label = "approved" if approved else "not approved"
        for event in events:
            queue_transactional_email(
                event.establishment.contact_email,
                f"Your Klink! event review: {event.title}",
                (
                    f"Hi {event.establishment.business_name},\n\n"
                    f"Your event “{event.title}” at {event.venue.name} was {status_label}.\n"
                    + (
                        "It is now available to discover in Klink!."
                        if approved
                        else "Please review the event details in your dashboard and contact the Klink! team if you need help."
                    )
                ),
            )

    @admin.action(description="Approve selected events")
    def approve_selected(self, request, queryset):
        pending_events = list(
            queryset.filter(approval_status="pending").select_related(
                "establishment", "venue"
            )
        )
        updated = queryset.filter(approval_status="pending").update(
            approval_status="approved",
            reviewed_at=timezone.now(),
            reviewed_by=request.user,
        )
        self._notify_reviewed(pending_events, approved=True)
        self.message_user(request, f"{updated} pending event(s) approved.")

    @admin.action(description="Reject selected events")
    def reject_selected(self, request, queryset):
        pending_events = list(
            queryset.filter(approval_status="pending").select_related(
                "establishment", "venue"
            )
        )
        updated = queryset.filter(approval_status="pending").update(
            approval_status="rejected",
            reviewed_at=timezone.now(),
            reviewed_by=request.user,
        )
        self._notify_reviewed(pending_events, approved=False)
        self.message_user(request, f"{updated} pending event(s) rejected.")


admin.site.register([
    EngagementEvent,
    DiscoveryBlock, DiscoveryMatch, DiscoverySwipe, Friendship,
    LocationPin, Outing, SafetyAlert, SafetyCheckIn, Venue, VerificationCode,
    VoucherClaim, WebSocketTicket,
], UnfoldModelAdmin)
