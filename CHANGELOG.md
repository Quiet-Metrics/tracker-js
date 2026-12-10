# Changelog

All notable changes to the Quiet Metrics `qm.js` tracker are documented here.
Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning: [SemVer](https://semver.org).

## [0.6.0] - 2026-12-10

### Added
- **Render proof.** With `data-proof`, the tracker sends the token written in the page back once, with the page address only: no referrer, screen width, language or visit marker. A tag injected by Turbo, `wire:navigate` or htmx confirms its own token; a `pushState` confirms none. A prerendered page confirms when it is shown. The proof tag and the regular `qm.js` tag can sit on the same page.
- **`data-mode="confirm"`.** For sites measured server side: the tracker only sends that confirmation, and nothing else (no page view, no event, no listener, no visit cookie). Like the regular tag, it still sets the opt-out marker when the page is opened with `?qm_ignore=1`. Opt-out (`qm_ignore`), automated browsers and `data-dnt="respect"` stop it like any other send.

## [0.5.0] - 2026-12-09

### Added
- **Events declared in the HTML.** `data-qm-event="Name"` on an element sends a `Name` event when it, or anything inside it, is clicked. Its properties are the `data-qm-event-<key>` attributes of the same element. The nearest declared element wins: one click sends at most one event, and a declared outbound link or download sends only the declared event. The name is cut at 120 characters, then trimmed (the platform refuses a trailing space); a blank name sends nothing.
- **Form submissions.** `<form data-qm-event="Name">` sends `Name` on `submit` (capture listener): a submission attempt, counted before any server-side validation. `method="get"` forms (any case) are ignored. No field name or value is read: neither `value`, `elements` nor `FormData`, only the form's `data-qm-event-*` attributes. Inside a declared form only the submission counts: a click there sends nothing, even on a declared button or under a declared container, and an outbound link or download inside it sends nothing either. The `FORM` tag is matched case-insensitively (XHTML). An undeclared form sends nothing.
- A form field named `getAttribute` (named fields shadow the form's own properties) throws nothing: that form is read as undeclared, and the outbound and download logic still runs.

### Changed
- The click listener is always attached, also with `data-outbound="false"` and without `data-downloads`; the outbound and download logic still runs only when one of them is enabled.
- Everything goes through `send()`: `qm_ignore`, `data-exclude`, `navigator.webdriver`, `data-dnt="respect"` and `__qmDisable` apply unchanged. Nothing new is written in the browser.
- Served weight: 3 547 bytes gzipped (3 342 before, +205), under the announced 4 KB. A line comment of the link logic became a full-line block comment, stripped from the served copy.

## [0.4.0] - 2026-09-24

### Changed
- **Only what the platform reads leaves the page.** `u` keeps only the `utm_source`, `utm_medium`, `utm_campaign` and `ref` parameters (plus the fragment when `data-hash="true"`); `r` is reduced to its origin. A form submitted with GET, a token or an email address in the URL no longer leaves the browser. No figure changes: the platform discarded the rest.
- The `url` property of the automatic `Lien sortant` and `Téléchargement` events drops its query string and fragment. These properties are stored; the platform now strips them on arrival as well, for older copies of the tracker.

### Build
- Served copies (`apps/platform/public/qm.js`, the WordPress plugin's `assets/qm.js`) are written by `sync.js` without the full-line block comments, the `/*!` license header excepted. The source keeps them. Served weight: 3 342 bytes gzipped (3 967 before), under the announced 4 KB. The Node harness runs the whole suite on the source and on the served copy, and guards the served weight.

## [0.3.0] - 2026-08-28

### Added
- **Visit continuity cookie.** The visitor fingerprint is recomputed on every hit from the subscriber network and the browser. When that network changes MID-VISIT (switching from mobile data to wifi), the fingerprint changes and the same person was counted as two unique visitors on the same day. `qm_visit` closes that: a first-party cookie of the tracked site, value `1`, sliding ten-minute window refreshed on each hit (`path=/`, `samesite=lax`, `secure` over https). It holds no identifier, its value being the same for everyone, and it is never set for someone who has opted out. Only its presence travels, as the `c` boolean of the payload.

### Changed
- `openVisit()` reads the cookie THEN refreshes it and returns the previous state, so the read cannot be lost to call ordering. Called after `shouldIgnore()`, therefore never for someone who opted out.
- Served weight: 3 962 bytes gzipped against the announced 4 KB ceiling. **38 bytes of headroom left.** Measure before adding anything: `gzip -9 -c apps/platform/public/qm.js | wc -c`.

## [0.2.0] - 2026-08-28

Full pre-publication review pending (the core PHP SDK and the Laravel bridge already went through theirs).

### Added
- Opt-out marker: a visitor loading any page of the tracked site with `?qm_ignore=1` stops being counted, and `?qm_ignore=0` puts them back into measurement. It is written on both sides, as a first-party `qm_ignore` cookie of that site (`path=/`, `samesite=lax`, `secure` over https, five years) and in `localStorage`: the cookie is the only one of the two a server-side SDK can read, `localStorage` takes over wherever the cookie is refused or cleared. The marker holds no identifier, is never transmitted, and exists only to stop measurement. The visit that stores it is not counted; the visit that removes it is counted right away. Covered by the Node harness (marker stored on both sides, hit suppressed, removal, exact name only, host cookies untouched, `localStorage` unavailable).

### Changed
- The published promise is now "no identification or tracking cookies" rather than "cookie-free". Nothing is stored on the visitor's device in order to measure them; the one exception is the opt-out marker, which they store themselves and which is exempt from consent as an expression of refusal.
- README size figures re-measured, having drifted twice, and the announced ceiling raised to 4 KB. The file is served AS IS: there is no minification step anywhere in the pipeline, contrary to what the README claimed. Source around 8.8 KB, roughly 3.7 KB gzipped as served, against the 4 KB ceiling. The README now carries the command that measures what is actually served, not a hypothetical minified build.

## [0.1.1] - 2026-08-27

Documentation and artwork only. `tracker.js` is unchanged since 0.1.0.

### Changed
- Banner redrawn to the current brand: product typefaces, the damped wave, title in ink.
- Banner tagline corrected. It read "100 % server-side", which is the claim of the PHP SDK and not of this package: qm.js runs in the browser. It now states what this package actually is, ES5 with no dependencies, under 2 KB min+gzip.

### Added
- `sync.js`, which keeps the served copies of qm.js aligned with this file as the single source of truth (`--check` reports drift without writing).

## [0.1.0] - 2026-07-24

First tagged snapshot (private beta).

### Added
- ES5, dependency-free, build-free tracker (< 2 KB min+gzip target): SPA pageviews, outbound links, opt-in downloads and 404 events, path exclusions, DNT/GPC respect, dev mode, first-party endpoint inferred from the script origin.
- `qm()` queue snippet, `qm.pageview()`, `__qmDisable` kill switch.
- Dependency-free Node test harness (26 tests).

### Fixed
- Documentation: legacy `wa()` call names corrected to `qm()`; the served-script tag deliberately carries no SRI hash (documented), first-party copy is the immutability path.
