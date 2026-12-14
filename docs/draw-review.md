# Draw AI review

Configure `TYPESAFE_API_KEY` as a Worker secret. Protect the Draw domain with Cloudflare Access and configure `FLOW_DRAW_ACCESS_ISSUER` (team issuer URL) and `FLOW_DRAW_ACCESS_AUD` (application audience). The backend verifies the signed JWT; it never trusts the header alone. No key is entered inside Draw. The legacy private header remains supported for API clients. Do not deploy until the authentication and provider secret are configured.

Upload screenshots, optionally describe what is wrong, and choose Review all. Each request sends a resized JPEG to TypeSafe's Jev 1.14 System One API. The original screenshots never need to leave the browser for manual editing or export. Jev's image and Box support is experimental; screenshot evidence cannot establish hidden backend bugs. The model returns independent presence decisions and candidate boxes. The application validates normalized geometry, gates on heuristic thresholds, deduplicates overlapping findings, and converts accepted targets to editable arrows using the selected style. Thresholds are not calibrated against Flow's screenshot corpus yet.

Review uses two concurrent requests, cancellation, per-image failures, and bounded in-memory caching. It does not replace manual annotations; it skips images edited while inference was active. Existing suggestions are replaced only after a successful review. Export all includes annotated screenshots and, when available, review.json with issue categories, source target coordinates and crop bounds and the user's intent. No generated code is executed.

Official API: https://docs.typesafe.ai/images and https://docs.typesafe.ai/primitives/box . Run node scripts/test-draw-review.mjs for mocked contract tests; live provider inference needs credentials and a representative labeled screenshot dataset. Profile actual navigation separately before promising latency improvements.

Jev starts disabled on every mount. Enabling the switch reveals the review controls; disabling it cancels pending work without clearing the Access session. No upload happens on enable alone.

Manual and arrow-based cropping and export resizing are local and non-destructive. Apply crop to all copies normalized crop bounds to the batch. Draw loads at the root of draw.finrow.pro once the Worker custom domain is bound. Verify the production build, hostname routing and Access policy before release.
