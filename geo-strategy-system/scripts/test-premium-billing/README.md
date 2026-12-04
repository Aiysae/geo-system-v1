# Local billing acceptance

Run `bash scripts/test-premium-journey.sh --billing` with `PREMIUM_EVIDENCE_PARENT` pointing to an existing evidence directory.

The shared runner copies application sources without environment files and uses disposable localhost PostgreSQL and Redis. `provider.cjs` supplies synthetic model and source-page responses and rejects unconfigured remote requests. No real customer, paid model call, payment or media delivery is involved.

The signed owner starts with ordinary credits 0 and premium credits 60000. The fixture asserts the ordinary ledger at every premium settlement. Coverage includes keyword actions, partially fulfilled questions, question cancellation and failure, article generation and concurrent replay, failed article refunds, research and diagnosis history, and real multipart knowledge imports.

Evidence includes `question-cancellation.json`, `question-failure.json`, `article-generation.json`, import snapshots and `billing-final.json`. The full fixture currently settles 41 premium credits and finishes with available 59959, held 0 and spent 41. News and commercial allowances remain 200 and 7200. A separate ordinary account spends 5 on titles and 2 on a successful import; failed imports refund their reservations.
