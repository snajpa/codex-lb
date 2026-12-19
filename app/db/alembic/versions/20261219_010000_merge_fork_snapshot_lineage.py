"""Join the deployed fork schema and the December upstream migration head."""

revision = "20261219_010000_merge_fork_snapshot_lineage"
down_revision = (
    "20261019_020000_add_read_snapshots",
    "20261219_000000_scale_api_key_credit_counters",
)
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
