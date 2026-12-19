"""Protect the derived table shared by the two historical snapshot revisions."""

from alembic import op


def other_snapshot_revision_is_applied(revision: str) -> bool:
    context = op.get_context()
    script = context.script
    if script is None:
        raise RuntimeError("Cannot determine the remaining analytical snapshot migration lineage")
    return any(
        item.revision == revision
        for head in context.get_current_heads()
        for item in script.iterate_revisions(head, "base")
    )
