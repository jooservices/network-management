# Network Management web

React application for Network Management. This folder is the application shell: navigation, theme, permissions, global errors, and the UI quality gate later screens reuse.

## Prerequisites

- Node.js 22 or newer (the host Node is enough)
- Google Chrome for Playwright. The runner reads `PW_CHROME_PATH` and otherwise uses `/usr/bin/google-chrome` when that file exists.

`npm run typecheck` and `npm run build` use TypeScript 7 (`tsc` from `@typescript/native`) with `strict` enabled. ESLint imports the TypeScript 6 API (`typescript` aliased to `@typescript/typescript6`) because typescript-eslint does not support the TypeScript 7 compiler API yet.

## Install

```bash
cd web
npm install
```

## Run the app

```bash
cp .env.example .env.local
npm run dev
```

The dev server listens on [http://127.0.0.1:5173](http://127.0.0.1:5173).

`VITE_USE_MSW=true` turns on Mock Service Worker in development: the browser answers from mocks instead of reaching the Go API. (Without it the dev server proxies `/api` and the WebSocket to the Go API on `127.0.0.1:8080`; `make dev` starts both.) With the mocks the shell reads mocked `GET /api/v1/me`, `GET /api/v1/version` and `POST /api/v1/auth/logout`. Persona and failure modes are request headers:

| Header           | Values                                           | Effect                                                           |
| ---------------- | ------------------------------------------------ | ---------------------------------------------------------------- |
| `x-nm-persona`   | `owner` (default), `operator`, `viewer`, `empty` | Account and dashboard persona returned by the matching endpoints |
| `x-nm-me`        | `401`, `403`, `500`                              | Problem response instead of an account                           |
| `x-nm-dashboard` | `500`                                            | Problem response instead of the dashboard summary                |
| `x-nm-delay`     | milliseconds, capped at 5000                     | Delay before `/api/v1/me` responds                               |

`GET /api/v1/dashboard/summary` returns owner, viewer or empty fixtures based on `x-nm-persona`. In development with `VITE_USE_MSW=true`, the realtime client also uses a fake WebSocket; browser tests can select `window.__NM_FAKE_WS_MODE__ = 'disconnected'` before navigation to exercise reconnecting and offline states.

Leave `VITE_USE_MSW` unset, or set it to anything other than `true`, to call a real backend on the same origin.

## Discovery and VM sync

`/discovery` (tabs Targets, Review queue, Runs; `?run=<id>` opens the live run and its per-host results) lives in `src/features/discovery/`, `/vm-sync` (and `/vm-sync/connections/new?type=&endpoint=&hostNodeId=`) in `src/features/hypervisor/`. Each has its own i18n namespace (`discovery`, `hypervisor`) and an MSW handler file (`mocks.ts`) that follows the Go handlers. Extra mock headers: `x-nm-discovery: 500|empty|busy`, `x-nm-hypervisor: 500|empty`, `x-nm-vault: locked`. Set `E2E_PORT` to run Playwright on another port when several worktrees share the machine.

## Scripts

| Command             | What it does                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| `npm run dev`       | Vite dev server                                                                                  |
| `npm run build`     | Typecheck and production build (`web/dist`)                                                      |
| `npm run preview`   | Serve the production build                                                                       |
| `npm run lint`      | ESLint and Prettier check                                                                        |
| `npm run typecheck` | `tsc -b --noEmit`                                                                                |
| `npm test`          | Vitest unit and component tests                                                                  |
| `npm run e2e`       | Playwright smoke in Chrome. `expectScreens` covers 1280, 1440, 1920 and 768 px in light and dark |

## Layout

- `@/` maps to `web/src` (Vite alias and TypeScript `paths`).
- `src/api/client.ts` is a small hand-written client. State-changing requests send `X-CSRF-Token` from the `nm_csrf` cookie and every request uses `credentials: 'include'`. A non-2xx JSON problem-details body becomes a thrown `ApiError` with the trimmed `X-Request-ID` when the header is present. Plain-language text for those errors lives in `src/ui/errors/messages.ts`.
- Copy is in `src/i18n/locales/en` only. Keys are namespaced per feature (`common:retry`, `shell:nav.dashboard`). `react/jsx-no-literals` rejects hard-coded strings in JSX children.
- Theme tokens are CSS custom properties. `data-theme="light"` and `data-theme="dark"` select the palette, including status colours for online, degraded, offline, unknown and maintenance. The choice `system`, `light` or `dark` is stored in `localStorage` under `nm-theme`. A `preferences.theme` value from `GET /api/v1/me` replaces that stored choice until the person picks a theme again in this page view.
- `usePermissions()` and `<Can permission="...">` read the account. A control the person cannot use stays disabled with the hint `Requires permission <name>`. Navigation entries for pages they cannot open are omitted.
- `401` sends the browser to `/sign-in?next=<path>`. `403` from the account request opens `/forbidden`. An unknown URL stays inside the shell on the not-found page. A direct URL to a hidden page explains the missing permission. A `5xx` response shows a toast with the request id.
- Playwright fixture `uiQuality` in `e2e/fixtures/ui-quality.ts` fails a test on a console error, a failed network request, or a serious or critical axe violation. `expectScreens(page, name)` compares screenshots at each width and colour scheme.

Update screenshot baselines with:

```bash
npm run e2e -- --update-snapshots
```
