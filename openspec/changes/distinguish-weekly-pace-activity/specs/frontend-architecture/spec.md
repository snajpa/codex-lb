## ADDED Requirements

### Requirement: Weekly pace distinguishes completed work from quota burn
The Weekly credits pace card SHALL display completed requests separately from a zero or unavailable quota burn measurement when the prepared snapshot contains activity for the selected averaging window.

#### Scenario: Completed work without a positive quota measurement
- **WHEN** a signed-in dashboard displays a selected window with recent successful requests from the eligible pool, but the quota burn is zero or unavailable
- **THEN** the card shows the count of completed requests in that window
- **AND** it distinguishes a flat quota reading from insufficient quota observations, without using the request count as a burn rate or as a depletion forecast
- **AND** the same result is visible immediately after re-login when that snapshot is available

#### Scenario: Older prepared snapshot does not contain activity evidence
- **WHEN** an older prepared result has no request count for the selected window
- **THEN** the card describes only what is known about quota burn and does not infer a request count
