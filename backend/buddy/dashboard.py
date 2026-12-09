import html
from datetime import timedelta

from django.db.models import Count
from django.db.models.functions import TruncDate
from django.utils import timezone
from django.utils.safestring import mark_safe

from .models import EngagementEvent, Establishment, Event, User, Venue


CHART_COLORS = ["#9b8cff", "#55d6be", "#ff8e72"]


def _svg_chart(labels, datasets, chart_type="line", title=""):
    width, height = 700, 250
    left, top, right, bottom = 48, 18, 688, 190
    plot_width, plot_height = right - left, bottom - top
    values = [value for dataset in datasets for value in dataset["values"]]
    maximum = max(values, default=0) or 1
    step = max(1, (maximum + 3) // 4)
    maximum = ((maximum + step - 1) // step) * step
    pieces = [
        f'<svg viewBox="0 0 {width} {height}" role="img" aria-label="{html.escape(title, quote=True)}" '
        'xmlns="http://www.w3.org/2000/svg">'
    ]

    for tick in range(5):
        value = maximum - tick * maximum / 4
        y = top + tick * plot_height / 4
        pieces.append(
            f'<line x1="{left}" y1="{y:.1f}" x2="{right}" y2="{y:.1f}" stroke="#343747" stroke-width="1"/>'
        )
        pieces.append(
            f'<text x="{left - 8}" y="{y + 3:.1f}" text-anchor="end" fill="#9ca3af" font-size="9">{value:g}</text>'
        )

    count = max(1, len(labels))
    for index, label in enumerate(labels):
        x = left + (plot_width * index / max(1, count - 1))
        if chart_type == "bar":
            group_width = plot_width / count
            bar_width = group_width * 0.72 / max(1, len(datasets))
            for series_index, dataset in enumerate(datasets):
                value = dataset["values"][index] if index < len(dataset["values"]) else 0
                bar_height = value / maximum * plot_height
                bar_x = left + group_width * index + group_width * 0.14 + bar_width * series_index
                pieces.append(
                    f'<rect x="{bar_x:.1f}" y="{bottom - bar_height:.1f}" width="{bar_width * 0.86:.1f}" '
                    f'height="{bar_height:.1f}" rx="3" fill="{dataset["color"]}"/>'
                )
        pieces.append(
            f'<text x="{x:.1f}" y="{bottom + 17}" text-anchor="middle" fill="#9ca3af" font-size="9">'
            f'{html.escape(label)}</text>'
        )

    if chart_type != "bar":
        for dataset in datasets:
            points = []
            for index, value in enumerate(dataset["values"]):
                x = left + (plot_width * index / max(1, count - 1))
                y = bottom - (value / maximum * plot_height)
                points.append(f"{x:.1f},{y:.1f}")
            if points:
                pieces.append(
                    f'<polyline points="{" ".join(points)}" fill="none" stroke="{dataset["color"]}" '
                    'stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>'
                )
                for point in points:
                    x, y = point.split(",")
                    pieces.append(
                        f'<circle cx="{x}" cy="{y}" r="2.5" fill="{dataset["color"]}"/>'
                    )

    legend_x = left
    for dataset in datasets:
        pieces.append(
            f'<circle cx="{legend_x}" cy="229" r="4" fill="{dataset["color"]}"/>'
            f'<text x="{legend_x + 9}" y="232" fill="#d1d5db" font-size="10">'
            f'{html.escape(dataset["label"])}</text>'
        )
        legend_x += 115 + len(dataset["label"]) * 5
    pieces.append("</svg>")
    return mark_safe("".join(pieces))


def _daily_values(queryset, field, start, end, distinct_user=False):
    values = queryset.filter(
        **{f"{field}__date__gte": start, f"{field}__date__lte": end}
    ).annotate(day=TruncDate(field))
    aggregation = Count("user_id", distinct=True) if distinct_user else Count("pk")
    return {row["day"]: row["total"] for row in values.values("day").annotate(total=aggregation)}


def dashboard_callback(request, context):
    today = timezone.localdate()
    start = today - timedelta(days=13)
    days = [start + timedelta(days=offset) for offset in range(14)]
    labels = [(day.strftime("%b ") + str(day.day)) for day in days]
    event_qs = EngagementEvent.objects.all()

    registrations = _daily_values(User.objects.all(), "date_joined", start, today)
    active_users = _daily_values(event_qs, "created_at", start, today, distinct_user=True)
    series_by_type = {}
    for row in (
        event_qs.filter(created_at__date__gte=start, created_at__date__lte=today)
        .annotate(day=TruncDate("created_at"))
        .values("day", "event_type")
        .annotate(total=Count("pk"))
    ):
        series_by_type.setdefault(row["event_type"], {})[row["day"]] = row["total"]

    def daily_series(event_type):
        counts = series_by_type.get(event_type, {})
        return [counts.get(day, 0) for day in days]

    last_30_days = timezone.now() - timedelta(days=30)
    funnel_counts = dict(
        event_qs.filter(created_at__gte=last_30_days)
        .values("event_type")
        .annotate(total=Count("pk"))
        .values_list("event_type", "total")
    )
    pending_events = Event.objects.filter(approval_status="pending").count()
    context["total_user_count"] = User.objects.filter(account_type="user").count()
    context["active_user_count"] = event_qs.filter(
        created_at__gte=timezone.now() - timedelta(days=1),
        user__isnull=False,
    ).values("user_id").distinct().count()
    context["pending_establishment_count"] = Establishment.objects.filter(
        verification_status="pending"
    ).count()
    context["active_venue_count"] = Venue.objects.filter(is_active=True).count()

    chart_data = [
        (
            "New accounts",
            "Daily registrations over the last 14 days",
            "bar",
            [{"label": "Accounts", "color": CHART_COLORS[0], "values": [registrations.get(day, 0) for day in days]}],
        ),
        (
            "Daily active users",
            "Unique users who signed in or used a tracked feature",
            "line",
            [{"label": "Active users", "color": CHART_COLORS[1], "values": [active_users.get(day, 0) for day in days]}],
        ),
        (
            "Map & event discovery",
            "Map opens and event searches per day",
            "line",
            [
                {"label": "Map views", "color": CHART_COLORS[0], "values": daily_series("map_view")},
                {"label": "Event searches", "color": CHART_COLORS[1], "values": daily_series("event_search")},
            ],
        ),
        (
            "Venue check-ins",
            "Successful check-ins at listed venues",
            "bar",
            [{"label": "Check-ins", "color": CHART_COLORS[2], "values": daily_series("venue_checkin")}],
        ),
        (
            "Event ticket funnel",
            "Event searches, detail views, and ticket link clicks · last 30 days",
            "bar",
            [{
                "label": "Interactions",
                "color": CHART_COLORS[0],
                "values": [
                    funnel_counts.get("event_search", 0),
                    funnel_counts.get("event_view", 0),
                    funnel_counts.get("ticket_click", 0),
                ],
            }],
        ),
        (
            "Social engagement",
            "Discovery likes, passes, and outings per day",
            "line",
            [
                {"label": "Likes", "color": CHART_COLORS[0], "values": daily_series("discovery_like")},
                {"label": "Passes", "color": CHART_COLORS[1], "values": daily_series("discovery_pass")},
                {"label": "Outings", "color": CHART_COLORS[2], "values": daily_series("outing_created")},
            ],
        ),
    ]
    context["engagement_charts"] = [
        {
            "title": title,
            "description": description,
            "svg": _svg_chart(labels if "funnel" not in title.lower() else ["Searches", "Details", "Tickets"], data, chart_type, title),
        }
        for title, description, chart_type, data in chart_data
    ]
    context["pending_event_count"] = pending_events
    context["approved_event_count"] = Event.objects.filter(approval_status="approved").count()
    return context
