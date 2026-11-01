# Network Management web

React application for Network Management. This folder is the frontend skeleton: routing, data fetching, internationalization, API mocks, and the UI quality gate. Screens built later sit on top of it.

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

`VITE_USE_MSW=true` turns on Mock Service Worker in development. `GET /api/v1/version` then returns the fixed dev payload (`0.0.0-dev`). Leave the variable unset, or set it to anything other than `true`, to call a real backend on the same origin.

## Scripts

| Command             | What it does                                                                |
| ------------------- | --------------------------------------------------------------------------- |
| `npm run dev`       | Vite dev server                                                             |
| `npm run build`     | Typecheck and production build (`web/dist`)                                 |
| `npm run preview`   | Serve the production build                                                  |
| `npm run lint`      | ESLint and Prettier check                                                   |
| `npm run typecheck` | `tsc -b --noEmit`                                                           |
| `npm test`          | Vitest unit and component tests                                             |
| `npm run e2e`       | Playwright projects at 1280, 1440, 1920, and 768 px, each in light and dark |

## Layout

- `@/` maps to `web/src` (Vite alias and TypeScript `paths`).
- `src/api/client.ts` is a small hand-written client. State-changing requests send `X-CSRF-Token` from the `nm_csrf` cookie and every request uses `credentials: 'include'`. A non-2xx JSON problem-details body becomes a thrown `ApiError`. Replace this module when the generated client exists.
- Copy is in `src/i18n/locales/en` only. Keys are namespaced per feature (`common:retry`, `home:title`). `react/jsx-no-literals` rejects hard-coded strings in JSX children.
- Theme tokens are CSS custom properties on `:root`. The dark palette redefines the same variables under `prefers-color-scheme: dark`.
- Playwright fails a test when the page writes a console error or a network request fails, checks `@axe-core/playwright` for serious and critical violations, and compares a screenshot at each project width and colour scheme.

Update screenshot baselines with:

```bash
npm run e2e -- --update-snapshots
```
