# Publish the public pages

Anyone can read these pages. Search engine directives do not restrict access.
Keep exports outside Git. Review all inline scripts, embedded documents, images,
links and downloads before publication. Each standalone UTF-8 file must be under
25 MiB. Disable Cloudflare analytics and automatic Git builds. Protect main,
keep Actions debug logging off and use a Pages-scoped token.

Use Node 24. Install dependencies with `npm ci --prefix static-pages --ignore-scripts`.
Run `node --test static-pages/*.test.mjs`. With the root dependencies and Playwright
Chromium installed, run `node static-pages/smoke.mjs` for a synthetic Pages check.

1. Check that HEAD matches reviewed main. Use read-only copies of the approved
   exports and verify their hashes. Set HOME_PAGE, LOOKBOOK and MOODBOARD to
   their absolute paths. Run `node static-pages/local.mjs check "$HOME_PAGE" "$LOOKBOOK" "$MOODBOARD"`.
2. After approval run the same command with `stage-approved` in place of `check`.
   The authenticated GitHub CLI needs release access to the dedicated private
   staging repository and permission to set the site repository's STATIC_RELEASE
   secret. Only ciphertext goes into the prerelease. Keep the printed tag for cleanup.
3. Run `gh workflow run publish.yml --ref main -f production=true` promptly.
   The secret binds temporary signed URLs and a one-time encryption key to the
   commit. If URLs expire, stage again. Never print the secret or enable tracing.
4. Verify exact response bytes on the deployment URL and public domains. Check
   headers, clean routes, 404s and absence of injected scripts. Purge stale caches
   if needed. Delete the temporary secret with `gh secret delete STATIC_RELEASE`
   and the matching prerelease with
   `gh release delete "$TAG" --repo benuehlinger/bens-notes-sealed-staging --cleanup-tag --yes`.
   Remove temporary local copies. Clean up interrupted runs before retrying.

For rollback, select the last verified gated production deployment in Pages and
check every domain. Preserve its credentials. Old public deployment URLs may
still work after rollback. Remove them separately if access must be revoked.
