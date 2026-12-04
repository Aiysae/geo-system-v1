# Media catalog acceptance

Run `bash scripts/test-premium-journey.sh --media-catalog` with `PREMIUM_EVIDENCE_PARENT` pointing to an existing evidence directory. Add `--api-only` for backend and existing media settlement checks only.

The shared runner copies application sources without environment files, uses disposable localhost PostgreSQL and Redis, and removes them on exit. The Next fixture blocks remote fetches; Python Playwright uses a separate headless Chromium and blocks remote browser URLs. No real account, media delivery, payment, or model call is used.

The catalog contains 27 news and 8 commercial synthetic rows, including a pre-migration row with no optional data. API checks cover metadata round trips, legacy callers, clearing, invalid inputs, permissions, saved-output scope, ordinary balances of 0 and 60000, duplicate orders and rejected-order quota release. A separate 20-item order finishes with 12 published, 5 rejected and 3 unknown receipts: news available 185, held 3, spent 12; all repeated receipts report no change. The existing `test-premium-journey/media.mts` also runs in another brand to check its 18/1/1 case, late receipt idempotency and renewal settlement.

Browser checks use the current edited article through the real handoff endpoint, then cover filtering, sorting, favorites, CSV export, quota selection, confirmation, submission, mobile geometry and operator maintenance. Before changing the operator's native select, the fixture waits for its React `onChange` binding. This prevents cold dev compilation from losing an interaction before hydration; the saved category and other metadata are still asserted against the API before and after editing.

Evidence includes `acceptance.json`, browser checks and screenshots. A failed run retains failure details and the isolated server log.
