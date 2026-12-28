import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

const origin = 'https://127.0.0.1:8987';
assert.notEqual(realpathSync(process.argv[2]), realpathSync(homedir()));
const password = readFileSync(join(process.argv[2], '.config/bens-field-notes/private/password'), 'utf8');
const browser = await chromium.launch({ headless: true });
try {
  for (const [width, colorScheme] of [
    [390, 'dark'],
    [1440, 'light'],
  ]) {
    const page = await browser.newPage({
      ignoreHTTPSErrors: true,
      viewport: { width, height: 840 },
      colorScheme,
    });
    page.setDefaultTimeout(5000);
    const response = await page.goto(origin);
    assert.equal(response.headers()['cache-control'], 'no-store, no-transform');
    assert.match(response.headers()['content-security-policy'], /default-src 'none'/);
    assert.equal((await page.request.get(origin + '/_worker.js')).status(), 404);
    await page.getByLabel('Password').fill('wrong');
    await page.getByRole('button').click();
    await page.waitForFunction(() => document.title.includes('Incorrect'));
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button').click();
    await page.waitForSelector('body[data-ready=yes]');
    await page.frameLocator('iframe').getByText('Nested document').waitFor();
    assert.equal(await page.locator('img').evaluate((img) => img.naturalWidth), 1);
    assert.equal(
      await page.evaluate(() =>
        fetch('/blocked').then(
          () => false,
          () => true,
        ),
      ),
      true,
    );
    const pending = page.waitForEvent('download');
    await page.getByText('Download').click();
    const download = await pending;
    assert.equal(readFileSync(await download.path(), 'utf8'), 'example');
    await page.reload();
    await page.getByText('Log out').click();
    await page.getByLabel('Password').waitFor();
    assert.equal((await page.context().cookies()).length, 0);
    await page.close();
    console.log('Passed', width, colorScheme);
  }
} finally {
  await browser.close();
}
