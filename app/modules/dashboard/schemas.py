from __future__ import annotations

from datetime import datetime
from typing import List, Literal

from pydantic import Field, field_validator

from app.modules.accounts.schemas import AccountSummary
from app.modules.read_snapshots.schemas import ReadSnapshotMetadata
from app.modules.shared.schemas import DashboardModel
from app.modules.usage.schemas import MetricsTrends, UsageWindow, UsageWindowResponse

DashboardOverviewTimeframeKey = Literal["1d", "7d", "30d"]


class DashboardOverviewTimeframe(DashboardModel):
    key: DashboardOverviewTimeframeKey
    window_minutes: int = Field(alias="windowMinutes")
    bucket_seconds: int = Field(alias="bucketSeconds")
    bucket_count: int = Field(alias="bucketCount")


class DashboardUsageCost(DashboardModel):
    currency: str
    total_usd: float = Field(alias="totalUsd")


class DashboardUsageMetrics(DashboardModel):
    requests: int | None = None
    tokens: int | None = None
    conversations: int = 0
    conversation_requests: int = 0
    cached_input_tokens: int | None = Field(default=None, alias="cachedInputTokens")
    error_rate: float | None = Field(default=None, alias="errorRate")
    error_count: int | None = Field(default=None, alias="errorCount")
    cancelled_count: int | None = Field(default=None, alias="cancelledCount")
    top_error: str | None = None


class DashboardMetricsComparisonPrevious(DashboardModel):
    requests: int
    tokens: int
    cost_usd: float = Field(alias="costUsd")


class DashboardMetricsComparison(DashboardModel):
    can_compare: bool = Field(alias="canCompare")
    previous: DashboardMetricsComparisonPrevious


class DashboardOverviewSummary(DashboardModel):
    primary_window: UsageWindow
    secondary_window: UsageWindow | None = None
    cost: DashboardUsageCost
    metrics: DashboardUsageMetrics | None = None
    comparison: DashboardMetricsComparison | None = None


class DashboardUsageWindows(DashboardModel):
    primary: UsageWindowResponse
    secondary: UsageWindowResponse | None = None


class DepletionResponse(DashboardModel):
    risk: float
    risk_level: str  # "safe" | "warning" | "danger" | "critical"
    burn_rate: float
    safe_usage_percent: float
    projected_exhaustion_at: datetime | None = None
    seconds_until_exhaustion: float | None = None


WeeklyCreditPaceStatus = Literal["behind", "on_track", "ahead", "danger"]
WeeklyCreditPaceConfidence = Literal["high", "medium", "low"]
WeeklyCreditRunwayStatus = Literal["safe", "tight", "runs_dry"]
WeeklyPaceWindowMinutes = Literal[5, 15, 60, 180]


class WeeklyCreditResetEvent(DashboardModel):
    at: datetime
    credits_returned: float


class WeeklyCreditApiKeyAttribution(DashboardModel):
    api_key_id: str | None = None
    name: str
    requests: int
    billable_tokens: int
    cached_tokens: int
    dominant_model: str


class WeeklyCreditPaceResponse(DashboardModel):
    burn_window_minutes: WeeklyPaceWindowMinutes = 180
    burn_rate_basis: Literal["quota", "traffic_calibrated"] = "quota"
    observed_quota_burn_rate_credits_per_hour: float | None = None
    burn_calibration_minutes: float | None = None
    burn_observed_request_count: int | None = None
    recent_successful_request_count: int | None = None
    burn_unpriced_request_count: int | None = None
    burn_calibration_unpriced_request_count: int | None = None
    total_full_credits: float
    total_actual_remaining_credits: float
    total_expected_remaining_credits: float
    actual_used_percent: float
    scheduled_used_percent: float
    delta_percent: float
    schedule_gap_credits: float
    smoothed_delta_percent: float
    smoothed_schedule_gap_credits: float
    pace_gap_smoothing_minutes: int
    # Legacy frontend field name kept as an alias-compatible value for one release.
    over_plan_credits: float
    projected_shortfall_credits: float
    pause_for_break_even_hours: float | None = None
    pace_multiplier: float | None = None
    throttle_to_percent: float | None = None
    reduce_by_percent: float | None = None
    pro_account_equivalent_to_cover_over_plan: float | None = None
    pro_accounts_to_cover_over_plan: int | None = None
    projected_depletion_hours: float | None = None
    projected_minimum_remaining_credits: float | None = None
    forecast_burn_rate_credits_per_hour: float | None = None
    scheduled_burn_rate_credits_per_hour: float
    headroom_percent: float
    headroom_credits: float
    burn_rate_recent_credits_per_hour: float | None = None
    depletion_eta_hours: float | None = None
    next_relief_in_hours: float
    next_relief_credits: float
    reset_events: list[WeeklyCreditResetEvent] = Field(default_factory=list)
    runway_status: WeeklyCreditRunwayStatus
    saturated_account_count: int
    top_api_keys: list[WeeklyCreditApiKeyAttribution] = Field(default_factory=list)
    add_pro_accounts: int | None = None
    status: WeeklyCreditPaceStatus
    account_count: int
    stale_account_count: int = 0
    inactive_account_count: int = 0
    confidence: WeeklyCreditPaceConfidence = "low"


class AccountQuotaBurnResponse(DashboardModel):
    account_id: str
    window: Literal["primary", "secondary"]
    window_minutes: int | None = None
    remaining_percent: float
    rate_percent_per_hour: float | None = None
    observation_minutes: float = 0.0
    sample_age_seconds: float
    generated_at: datetime
    freshness_seconds: float
    stale: bool
    reset_at: datetime | None = None
    projected_exhaustion_at: datetime | None = None


class ApiSpendProjectionResponse(DashboardModel):
    lookback_minutes: int = 60
    observed_minutes: float
    requests: int
    requests_with_cost: int
    requests_with_uncached_comparison: int
    recorded_cost_usd: float | None = None
    projected_24h_usd: float | None = Field(default=None, alias="projected24hUsd")
    projected_uncached_24h_usd: float | None = Field(default=None, alias="projectedUncached24hUsd")
    cached_input_percent: float | None = None
    requested_priority_delivered_default: int = 0


class DashboardOverviewResponse(DashboardModel):
    snapshot: ReadSnapshotMetadata | None = None
    last_sync_at: datetime | None = None
    timeframe: DashboardOverviewTimeframe
    accounts: List[AccountSummary] = Field(default_factory=list)
    summary: DashboardOverviewSummary
    windows: DashboardUsageWindows
    trends: MetricsTrends
    depletion_primary: DepletionResponse | None = None
    depletion_secondary: DepletionResponse | None = None
    weekly_credit_pace: WeeklyCreditPaceResponse | None = None
    quota_burn: list[AccountQuotaBurnResponse] = Field(default_factory=list)
    api_spend_projection: ApiSpendProjectionResponse | None = None


class DashboardProjectionsResponse(DashboardModel):
    snapshot: ReadSnapshotMetadata | None = None
    weekly_credit_pace_windows: dict[WeeklyPaceWindowMinutes, WeeklyCreditPaceResponse | None] = Field(
        default_factory=dict
    )
    depletion_primary: DepletionResponse | None = None
    depletion_secondary: DepletionResponse | None = None
    weekly_credit_pace: WeeklyCreditPaceResponse | None = None
    quota_burn: list[AccountQuotaBurnResponse] = Field(default_factory=list)

    @field_validator("weekly_credit_pace_windows", mode="before")
    @classmethod
    def parse_persisted_window_keys(cls, value: object) -> object:
        # JSON object keys are strings; Literal[int] intentionally does not
        # coerce them. Only the supported contract values may be restored.
        if isinstance(value, dict):
            return {int(key) if key in ("5", "15", "60", "180") else key: item for key, item in value.items()}
        return value

class DashboardRequestActivityDay(DashboardModel):
    date: str
    requests: int = Field(ge=0)


class DashboardRequestActivityResponse(DashboardModel):
    days: list[DashboardRequestActivityDay] = Field(default_factory=list)
