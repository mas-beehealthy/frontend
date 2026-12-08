# BeeHealthy frontend — agent guide

This is an Expo/React Native app for iOS, Android, and static web. Prioritize mobile-first patterns and cross-platform compatibility. Use the repository's npm lockfile. See [the frontend map](../docs/frontend.md) and update shared docs when routes, contracts, or workflows change.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

```bash
npm ci                      # install locked dependencies
npx expo install <package>  # use for SDK-compatible app dependencies
npm start                   # start the dev server
npm run lint
npm run typecheck
npm test                    # offline API and helper tests
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done; run relevant tests and report any failures separately. See [development](../docs/development.md#tests-and-validation-boundaries) for the known API-origin test mismatch.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `app/`; `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `app/`. The authenticated tabs are Home, Scan, Food swaps, and Pantry.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## Local builds and UI testing

`npm run ios` and `npm run android` compile local development builds; use `npx expo start --ios` or `--android` to start against an already-installed client. Playwright tests the static web export and Maestro uses local simulator/emulator builds against the loopback fixture. See [local UI testing](../docs/ui-testing.md). Do not run hosted workflows or link a cloud project for these tests. Store signing and OTA updates are not configured.

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, rebuild the local client with `npm run ios` or `npm run android`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md
