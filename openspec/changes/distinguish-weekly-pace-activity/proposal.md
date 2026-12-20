## Why

Weekly quota observations can stay flat across a window with completed requests. The card currently shows only the quota verdict, so returning to the dashboard can make ongoing work look idle even when the new snapshot loaded correctly.

## What changes

- Include completion counts for selected windows with no positive measured or calibrated burn.
- Show activity separately from the absence of a positive quota measurement. Keep the existing quota math, averaging windows, and snapshot cadence.
- Continue to serve prepared snapshots. Do not query request history in the dashboard HTTP handler or add a database migration.
