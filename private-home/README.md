# Private Pages release

The production workflow replaces the entire site with one Pages advanced-mode worker.
It never deploys the Astro build. Only trusted pushes to main and manual runs on main
can deploy. Protect main and review all workflow and dependency changes before merging.
Anyone who can change a trusted workflow can access its secrets. Keep Actions debug
logging off. Keep the Cloudflare token scoped to Pages and set the Pages project to
fail closed if the worker quota runs out.

## Test locally

Use Node 24 from the repository root. Run `node --test private-home/*.test.mjs`.
For a local smoke test install the root Playwright dependencies and Chromium, then run
the following in a shell. Keep the temporary directory private and use synthetic data only.

```sh
npm ci --prefix private-home --ignore-scripts
stage=$(mktemp -d)
node private-home/fixture.mjs "$stage/sample.html"
HOME="$stage" node private-home/local.mjs prepare "$stage/sample.html"
RUNNER_TEMP="$stage" node --input-type=module -e '
  import { readFileSync } from "node:fs"
  Object.assign(process.env, JSON.parse(readFileSync(process.env.RUNNER_TEMP + "/.config/bens-field-notes/private/release.json")))
  await import("./private-home/assemble.mjs")'
bin="$PWD/private-home/node_modules/.bin/wrangler"
(cd "$stage" && CI=true WRANGLER_SEND_METRICS=false "$bin" pages dev pages --ip 127.0.0.1 --port 8987 --local-protocol https --compatibility-date 2026-01-01)
```

Run `node private-home/smoke.mjs /absolute/path/to/stage` in another terminal.
Only the isolated headless context ignores the local certificate. Stop Wrangler afterward.
Local Pages dev uses Wrangler's middleware bundler. Production skips bundling.

## Stage and release

1. Review the standalone UTF-8 HTML offline. Check embedded data, scripts, downloads
   and links. Include a native POST form targeting `/logout`. Keep all inputs outside
   every checkout. The gzip limit is 700 KiB.
2. Run `node private-home/local.mjs prepare /absolute/path/to/file.html`.
   This creates or reuses a random password in `~/.config/bens-field-notes/private/password`.
   Save it securely. The adjacent `release.json` contains encrypted chunks and session
   material. Each preparation rotates the session key. A failed preparation leaves
   the last successful release in place. Stop on failure.
3. After explicit approval only, run `node private-home/local.mjs upload --approved`.
   For a synthetic rollout use the isolated `HOME="$stage"` on this command too,
   with `GH_TOKEN` supplied through the environment from the authenticated CLI. Never mix
   staging and production credentials. The CLI sends each part over stdin to GitHub
   Actions secrets, then updates the manifest last. Retry the complete upload after
   interruption. Mixed releases fail validation. Older surplus parts are ignored.
4. Confirm the exact reviewed main SHA is still current before an approved fast-forward
   push. For a content-only change, dispatch the workflow on main after approval.
   Uploading secrets alone does not start it. Check the confirmed deployment hostname
   and production domains for sign-in, denied asset paths, no-store headers, valid
   login and logout. Old deployment URLs may remain accessible. Check them separately
   and purge stale public caches as needed.

## Rollback

Pause new main deployments. In Cloudflare Pages select the last verified gated
deployment and roll back. Verify each hostname again. A rollback restores that
deployment's password and session key. For compromised credentials, prepare a new
release with fresh credentials instead. Restore known-good secrets before resuming
publishes. Rolling back to the former public site makes it public again.
