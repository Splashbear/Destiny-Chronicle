# Destiny Chronicle

**Live site: [destinychronicle.com](https://destinychronicle.com)**

## Overview
Destiny Chronicle is an activity history and Post Game Carnage Report (PGCR) journal for Destiny 1 and Destiny 2. It answers one question: "I wonder what I was doing in Destiny on this date, back in X year?" Pick a date and revisit everything you played on it, across every year, character and platform.

I have about .01% coding skill. The app was built using Cursor AI agents and took about 6 months intially, though it's been worked on for almost a year and a half. This is a niche project for a specific desire of mine, but hopefully it's helpful for others.

## Features
- **On This Day**: Every activity you played on a chosen date, grouped by year, across Destiny 1 and Destiny 2. Destiny 1 and Destiny 2 accounts are always kept separate, never merged.
- **Guardian Firsts**: Celebrate your first steps as a Guardian with your First Ever activity. Reminisce about your first clear of each raid and dungeon, including your first solo or solo flawless dungeon clear, plus Story and Pantheon milestones.
- **Activity Breakdown**: How many games and how much time you've played, by activity type and by year.
- **Played With**: The Guardians you've played with most, with your games together (Destiny 2 for now; Destiny 1 is coming).
- **Titles & Seals**: Check the titles you've earned and which you've got your eyes on. Sort by release date (newest first) or alphabetically.
- **Export**: Export activities, Guardian Firsts, titles and account summary to Excel/CSV for offline archiving.
- **Phone and tablet layout**: A date bar with swipe-to-change-day and a bottom tab bar. See [`docs/FEATURES.md`](./docs/FEATURES.md) for details.
- **Tyra's Notes**: An optional narrator toggle in the header. Tyra Karn's lines caption the engram opening screens. Turn it off for plain captions.

## Accuracy
Accuracy is the whole point. Social spaces (the Tower, the Farm, and similar hubs) never count as activities, only your current characters count toward totals, and automated checks compare the site's game counts and play time against Bungie's own activity history before changes ship.

## Localization
- **Destiny 2** activity and title names come from the Bungie manifest in your browser's language when Bungie has a matching culture (`en`, `fr`, `es`, `de`, `pt-br`, `ja`, `zh-chs`, `zh-cht` and others). The app maps `navigator.language` to the nearest Bungie culture (for example `pt` → `pt-br`, `zh-CN` → `zh-chs`) and falls back to English.
- **Destiny 1** activity names use bundled English JSON only. Bungie doesn't offer multi-language Destiny 1 definitions the way it does for Destiny 2, so D1 labels stay in English.
- UI text (tabs, column headers, PGCR strings) uses a small in-app translation map for the same cultures. To override, set the `localStorage` key `destiny-chronicle-locale` to a Bungie culture code (for example `fr`).

## Limitations
- The Destiny API doesn't organize PGCRs by date. The only way to show a single day is to pull every history for every character and collate them, and with multiple characters across multiple platforms that adds up to thousands of reports very quickly. I used to say this would stay slow until someone built a searchable database of all PGCRs... so I built one. Destiny Chronicle now reads older games from its own PGCR archive and only asks Bungie's live API for recent ones. A first load still takes a little time, about as long as it takes Ghost to open a locked door, but it's much faster than it was.
- "You should add X feature." I purposely tried not to step on the toes of devs who have similar sites, or sites whose info would dovetail nicely with this app. DIM, Braytech, Destiny Heatmap, raid.report, dungeon.report and others all have similar and better takes on specific features. This app just aims to bring this very specific info into one easier display, and it won't replace any of those sites. Maybe one day someone will add it as a feature to their site, but until then, Destiny Chronicle is here to fill that niche :)

## PGCR Read API
A lightweight Node.js API server reads archived PGCR data and falls back to the live Bungie API automatically. See [`API_SERVER.md`](./API_SERVER.md) and [`api-server/README.md`](./api-server/README.md).

**Key features:**
- Watermark-based routing (archive for older activities, live Bungie API for recent ones)
- Lean activity format optimized for "On This Day" queries
- Configurable paths to Parquet archives
- Membership and instance ID lookups

## Installation
1. Clone the repository: `git clone https://github.com/Splashbear/Destiny-Chronicle.git`
2. Install dependencies: `npm install` (Node.js 20 or newer)
3. Set your own Bungie API key (create an application at [bungie.net/en/Application](https://www.bungie.net/en/Application)). The app reads it from `bungie.API_KEY` in the files under `src/environments/` (`environment.ts` for local development, `environment.prod.ts` for production builds). A browser app ships its key in the built bundle, so register the key with your site's origin, and don't commit a key you want to keep private.
4. Optional analytics: leave `analytics.googleMeasurementId` and `analytics.cloudflareToken` empty to turn them off. See [`docs/analytics-setup.md`](./docs/analytics-setup.md).

## Usage
1. Run locally: `npm start` (runs `ng serve` with the dev proxy)
2. Open `http://localhost:4200`
3. Search for players (Bungie Name, membership ID, or several names at once) and explore On This Day, Guardian Firsts, Activity Breakdown, Played With and Titles.

## Testing
- Type check: `npx tsc -p tsconfig.app.json --noEmit`
- Utility specs: `npm run test:utils`
- Unit tests: `npm test` (Angular, needs a local Chrome)
- End-to-end checks: `npx playwright test --project=chromium` (specs are in `e2e/`; screenshots go to `e2e/artifacts/`, which isn't committed)
- API server: `cd api-server && npm ci && npm run build && npm test`

## Deployment
- Build for production: `npm run build`
- The site deploys to GitHub Pages automatically on every push to `master` (see `.github/workflows/deploy.yml`). If you host it elsewhere, set up SPA routing (for example a 404 redirect).
- The PGCR Read API is deployed separately; see [`api-server/README.md`](./api-server/README.md).

## Acknowledgements
- The Destiny Devs Discord was invaluable in helping me with questions about the APIs and ways of displaying the information. If you're serious about making a Destiny API app, it's a must-join.
- Destiny Item Manager has made some of its API work available to the Destiny dev community, and its tools were incredibly helpful in speeding up building the site.
- NoLifeKing on the Destiny Devs Discord was inspired by my question about how to display PGCRs and whipped up a display site. He has generously opened that site up for developers, and it's the site my PGCR links use.
- Chrisfried, of Destiny Heatmap, made his site's code open source, and it provided both the initial code and the motivation for my site.

## Project documentation
- **CHANGELOG.md**: One note per merged pull request, newest first
- **docs/FEATURES.md**: What each tab shows, including the phone and tablet layout
- **docs/KNOWN-LIMITS.md**: Known limits of the data
- **docs/analytics-setup.md**: Analytics setup and the privacy-preserving custom events
- **docs/setup-guide.md**: Setup and run instructions
- **RAID_DUNGEON_HASHES.md**: Raid and dungeon activity hash reference

## Contributing
Pull requests are welcome! Please open an issue for any bugs or feature requests.

## License
MIT License
