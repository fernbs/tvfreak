# TVFREAK

[Open TVFREAK](https://fernbs.github.io/tvfreak/) · [Android TV](https://github.com/fernbs/NuvioTV/releases/latest) · [TV web shortcut](https://github.com/fernbs/tvfreak-tv/releases/latest)

Track series and films, resume playback, and discover titles using viewing history and explicit preferences.

## Development

Use Node.js 24 or newer. Install dependencies with `npm ci` in the project root and `npm ci --legacy-peer-deps` in `worker/`. Use an isolated local D1 database for development.

```sh
cd worker
npx wrangler d1 migrations apply tvfreak --local
npm run dev
```

In a second terminal at the project root, run `npm run dev`. Set VITE_WORKER_URL to the local Worker URL, VITE_TMDB_BEARER_TOKEN for metadata and VITE_OMDB_API_KEY for ratings in an untracked .env.local. Browser variables are visible to clients. Keep server secrets in Cloudflare.

## Verification

Run `npm test`, `npm run typecheck` and `npm run build`. The test suite runs against disposable SQLite and includes the [TV add-on](tv-addon/README.md). With Chrome and Playwright installed, run `npm run test:browser` to check navigation, recommendations, posters and theme persistence. See [viewing states](STATUS_LOGIC.md) and [rating sources](RATING_DISPLAY_SPEC.md).

## Publication

Push to main to run tests, migrate D1, deploy both Workers and publish GitHub Pages. Keep the [two instances](DEPLOYMENT_SPEC.md) separate. Vite generates dist during the build. Wrangler builds worker/src/index.ts directly. Regenerate the install icons with `node scripts/generate-icons.mjs` after editing public/icon.svg.
