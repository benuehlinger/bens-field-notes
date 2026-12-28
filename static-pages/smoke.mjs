import { chromium } from 'playwright';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { assemble, names, seal } from './release.mjs';

const dir = mkdtempSync(join(tmpdir(), 'static-smoke-'));
const origin = 'http://127.0.0.1:8987';
let server, browser;
try {
  const files = names.map((name) =>
    Buffer.from(
      `<!doctype html><title>${name}</title><h1>${name}</h1><iframe sandbox srcdoc="<p>Nested</p>"></iframe><script>document.body.dataset.ready="yes"</script><img alt="" src="data:image/png;base64,${randomBytes(19500000).toString('base64')}">`,
    ),
  );
  const { key, assets } = seal(files);
  const expected = { target: 'production', commit: 'b'.repeat(40) };
  const urls = assets.map(({ hash }, i) => ({
    hash,
    url:
      'https://release-assets.githubusercontent.com/github-production-release-asset/' +
      i +
      '?sig=test&se=' +
      new Date(Date.now() + 600000).toISOString(),
  }));
  await assemble({ ...expected, key, assets: urls }, expected, join(dir, 'pages'), async (u) => {
    const bytes = assets[Number(u.pathname.split('/').at(-1))].bytes;
    return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
  });
  await assert.rejects(fetch(origin));
  server = spawn(
    join(import.meta.dirname, 'node_modules/.bin/wrangler'),
    [
      'pages',
      'dev',
      'pages',
      '--ip',
      '127.0.0.1',
      '--port',
      '8987',
      '--compatibility-date',
      '2026-01-01',
    ],
    {
      cwd: dir,
      detached: true,
      stdio: 'ignore',
      env: { PATH: process.env.PATH, HOME: dir, CI: 'true', WRANGLER_SEND_METRICS: 'false' },
    },
  );
  for (let i = 0; i < 60; i++) {
    if (await fetch(origin + '/missing').catch(() => null)) break;
    await delay(250);
  }
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.context().addCookies([{ name: 'legacy', value: 'old', url: origin }]);
  for (const [i, path] of ['/', '/lookbook', '/moodboard'].entries()) {
    const response = await page.goto(origin + path);
    assert.equal(response.status(), 200);
    assert.ok(Buffer.from(await (await fetch(origin + path)).arrayBuffer()).equals(files[i]));
    assert.match(response.headers()['cache-control'], /no-store/);
    assert.match(response.headers()['x-robots-tag'], /noindex/);
    assert.equal(await page.locator('body').getAttribute('data-ready'), 'yes');
    await page.frameLocator('iframe').getByText('Nested').waitFor({ timeout: 3000 });
    const canonical = await fetch(origin + '/' + names[i], { redirect: 'manual' });
    assert.equal(new URL(canonical.headers.get('location'), origin).pathname, path);
  }
  for (const path of ['/login', '/logout', '/missing', '/_worker.js'])
    assert.equal((await fetch(origin + path)).status, 404);
  console.log('Local Pages smoke passed.');
} finally {
  await browser?.close();
  if (server?.pid) process.kill(-server.pid, 'SIGTERM');
  rmSync(dir, { recursive: true, force: true });
}
