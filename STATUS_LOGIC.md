# TVFREAK library and playback

## Home and library

The web app and TV add-on read the D1 views in `0006_home_queues.sql`. Use the returned `queue` for shelves, labels, filters and statistics. The raw `status` field has a separate role. For example, an unstarted series may have aired episodes and a stored status of `watching`.

| Queue | TV | Placement |
|---|---|---|
| watchlist | Por empezar | Saved with no regular episode history or active pause. Release alone does not count as playback. |
| watching | Seguir viendo | A positive pause, or regular episode history with a backlog or a new release due. |
| caughtup | Al día | All aired episodes watched and the series is still open. |
| completed | Terminadas / Vistas | Watched film or finished series. A new pause can represent a rewatch. |
| dropped | Abandonadas | Explicitly set aside. Automatic refresh skips status changes. |

Personal lists are independent collections. Their Watchlist sections show only unstarted films. Library retains the full lists. The Modern TV layout omits matching TVFREAK queue cards when a native Continue Watching card already offers playback. Personal lists keep their entries.

## Episode state

- Only regular seasons count. The current season uses the last aired episode number. Earlier aired seasons use episode counts. Marking by season fetches individual dates and skips future or undated episodes.
- An aired gap takes priority over future release dates. A series with a gap stores `watching`. Otherwise it stores `plantowatch` until the show ends or is cancelled with no further announced episodes.
- The TV client reports playback separately from history. A start at zero preserves an existing pause. A stop at or above 80% records completion. A matching watch event clears the pause. Removing the last regular watch without a pause puts an open title back on Watchlist.
- The web app refreshes on open, return to foreground and reconnect. Metadata checks are throttled per device. A timestamp guard prevents a late metadata write from replacing a newer edit. D1 compares release dates in UTC. The web calendar uses local dates, so check midnight releases across time zones.

## Local verification

Use Node 24 or newer. From the app folder run `npm test`. The suite includes four TV cases using `tv-addon/worker.js`. Set `TVFREAK_TV_WORKER` only to test a different copy. Run `npm run test:browser` with Chrome and Playwright installed. The optional `PLAYWRIGHT_MODULE` variable accepts an absolute module path. These tests use disposable SQLite, the actual Worker routes and simulated providers.
