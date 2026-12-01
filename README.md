# Destiny Chronicle

## Overview
Destiny Chronicle is a Destiny activity history application for Destiny 1 and Destiny 2 players. It acts as a Destiny 2 activity history tracker and PGCR journal, letting you revisit what you were doing on any given date across years of play.
I have about .01% coding skill, the app was built using Cursor AI agents and took about 6 months. This a niche project for a specific desire of mine, but hopefully it's helpful for others. 

## Features
- **Activity History Tracking**: Fetches and displays activities across Destiny 1 and Destiny 2 for a single chosen date. Meant to answer the question "I wonder what I was doing in Destiny on this date, back in X year", and to serve as a Destiny 2 activity history tracker you can revisit any time.
- **Guardian Firsts**: Celebrate your first steps as a Guardian with your First Ever activity. Reminisce about your first clear of each raid and dungeon, including your first solo or solo flawless dungeon clear.
- **Titles & Seals**: Check the titles you've earned and which you've got your eyes on. Titles can be sorted by release date (newest first) or alphabetically.
- **Export**: Export activities, Guardian Firsts, titles, and account summary to Excel/CSV for offline archiving.
- **Phone and tablet layout** (screens up to 1024px wide): a sticky date bar with previous/next/Today and a native date picker, sideways account chips, a bottom tab bar (Today, Firsts, Breakdown, Titles, More), On This Day years that start collapsed, two-line activity cards, stacked Activity Breakdown cards instead of the wide table, and short headline summaries on Firsts, Breakdown and Titles. Swipe sideways on the date bar to change the day. Desktop (1025px and wider) keeps the full layout.
- **Tyra's Notes**: an optional narrator toggle in the header (on by default, remembered in your browser). Tyra Karn's lines caption the engram opening screens. Turn it off for plain captions.

Pantheon Events on **Guardian Firsts** (legacy Pantheon, Monument of Triumph Pantheon placeholder, Rite of the Nine) use the same stacked card layout as Story milestones. Add MoT activity hashes in `src/app/config/pantheon.config.ts` after the June 9, 2026 patch.

## Localization

- **Destiny 2** activity and title names come from the Bungie manifest in the browser’s language when a matching culture is available (`en`, `fr`, `es`, `de`, `pt-br`, `ja`, `zh-chs`, `zh-cht`, and others listed in manifest metadata). The app maps `navigator.language` / `navigator.languages` to the nearest Bungie culture (for example `pt` → `pt-br`, `zh-CN` → `zh-chs`) and falls back to English.
- **Destiny 1** activity names use bundled English JSON only; Bungie does not expose multi-locale D1 definition downloads comparable to D2, so D1 labels stay in English even when the browser is set to another language.
- UI chrome (tabs, breakdown column headers, PGCR-lite strings) uses a small in-app translation map for the same cultures. Optional override: set `localStorage` key `destiny-chronicle-locale` to a Bungie culture code (for example `fr`).

## Limitations
- The Destiny API does not organize the Post Game Carnage Reports (PGCRs) by date. The only way to get information displayed is to call ALL histories for each character and collate them. Many players had multiple characters across multiple platforms. Each character, each platform adds up to thousands of reports very quickly. Every effort has been made to make the initial load of a user as fast as possible, but it'll still take about as much time as it takes Ghost to open a locked door. Until someone creates a searchable database of all PGCRS (15 billion and counting) and let's devs access it via API...this is as fast as it'll be. 
- "You should add X feature". I purposefully tried not to step on the toes of devs who've got similar sites, or have sites whose info would dovetail nicely with this app. DIM, Braytech, Destiny Heatmap, raid.report, dungeon.report, etc, all have similar and better applications of specific features. This app just aimed to bring the very specific info into one easier display, but it won't replace any of those sites. Maybe one day someone will add it as a feature to their site, but until Braytech or DIM decide it's worth the effort, Destiny Chronicle is here to fill that niche :). 


## PGCR Read API

A lightweight Node.js API server for reading archived PGCR data with automatic fallback to live Bungie API. See [`API_SERVER.md`](./API_SERVER.md) and [`api-server/README.md`](./api-server/README.md) for details.

**Key Features:**
- Watermark-based routing (archive for old activities, live Bungie API for recent)
- Lean activity format optimized for "On this Day" queries
- Configurable paths to Parquet archives
- Membership and instance ID lookups

## Installation
1. Clone the repository: `git clone https://github.com/Splashbear/Destiny-Chronicle.git`
2. Install dependencies: `npm install` (Node.js 20 or newer)
3. Set your own Bungie API key (create an application at [bungie.net/en/Application](https://www.bungie.net/en/Application)). The app reads it from `bungie.API_KEY` in the files under `src/environments/` (`environment.ts` for local development, `environment.prod.ts` for production builds). Use a key registered for your own app, and do not commit a key you want to keep private. A browser app ships its key in the built bundle, so register it with your site's origin.
4. Optional analytics: leave `analytics.googleMeasurementId` and `analytics.cloudflareToken` empty to turn them off. See [`docs/analytics-setup.md`](./docs/analytics-setup.md).

## Usage
1. Run locally: `npm start` (this runs `ng serve` with the dev proxy)
2. Open `http://localhost:4200`
3. Search for players (Bungie Name, membership ID, or chip-style multiple names) and view their activity history, Guardian Firsts, Activity Breakdown, and Titles.
4. On a phone or tablet width, use the date bar at the top and the bottom tab bar. The Tyra's Notes toggle is in the header.

## Testing
- Type check: `npx tsc -p tsconfig.app.json --noEmit`
- Utility specs: `npm run test:utils`
- Unit tests: `npm test` (Angular, needs a local Chrome)
- End-to-end checks: `npx playwright test --project=chromium` (specs are in `e2e/`; screenshots go to `e2e/artifacts/`, which is not committed)
- API server: `cd api-server && npm ci && npm run build && npm test`

## Acknowledgements
- The Destiny Devs Discord was invaluable in helping me with questions regarding the API's and methods of displaying the information. If you're serious about making your Destiny API app, this is a "must join".
- Destiny Item Manager has made available some of their API to the Destiny Dev community, and their tools were incredibly helpful in speeding up the site building process.
- User NoLifeKing on the Destiny Dev Discord was inspired by my question of how to display the PGCR's and whipped up a display site. He has generously opened that site up for developers and it is this site that I use in my PCGR links. 
-User Chrisfried, of the Destiny Heatmap site, has allowed his site's code to be open source and available, and it provided both the intial code and the motivation for my site. 

## Deployment
- Build for production: `npm run build` or `ng build --configuration production`
- Deploy: Netlify or GitHub Actions (see `.github/workflows/deploy.yml`). Ensure SPA routing (e.g. 404 redirect) is configured for your host.

## Project documentation

- **CHANGELOG.md** – One note per merged pull request, newest first
- **docs/FEATURES.md** – What each tab shows, including the phone and tablet layout
- **docs/analytics-setup.md** – Analytics setup and the privacy-preserving custom events
- **docs/KNOWN-LIMITS.md** – Known limits of the data
- **PROJECT_STATUS.md**, **PROJECT_CONTEXT.md**, **TECHNICAL_DOCUMENTATION.md** – Historical notes from earlier in the project (kept for reference, no longer kept current)
- **docs/project-report.md** – Project report (features, technical implementation, known issues)
- **docs/setup-guide.md** – Setup and run instructions
- **PERFORMANCE_FEATURES.md** – Smart data prioritization and cache display
- **RAID_DUNGEON_HASHES.md** – Raid and dungeon activity hashes reference

## Contributing
Pull requests are welcome! Please open an issue for any bugs or feature requests.

## License
MIT License
