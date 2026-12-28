import assert from 'node:assert/strict'
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'

const origin = 'https://fixture.example'
const password = 'synthetic + & café ' + randomBytes(24).toString('hex')
const html = '<!doctype html><title>Synthetic private fixture</title>'
const digest = value => createHash('sha256').update(value).digest()
const iv = randomBytes(12)
const cipher = createCipheriv('aes-256-gcm', digest('home-content-v1:' + password), iv)
const ciphertext = Buffer.concat([iv, cipher.update(gzipSync(html)), cipher.final(), cipher.getAuthTag()])
const payload = {
  sealed: ciphertext.toString('base64'),
  passwordDigest: digest(password).toString('hex'),
  sessionKey: randomBytes(32).toString('hex'),
}

async function fixture(t, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'home-gate-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'package.json'), '{"type":"module"}')
  await copyFile(new URL('./worker.js', import.meta.url), join(dir, '_worker.js'))
  const exports = Object.entries({ ...payload, ...overrides })
    .map(([name, value]) => 'export const ' + name + ' = ' + JSON.stringify(value))
  await writeFile(join(dir, 'payload.js'), exports.join('\n'))
  const { default: worker } = await import(pathToFileURL(join(dir, '_worker.js')))
  return async (path, init) => {
    const response = await worker.fetch(new Request(new URL(path, origin), init), {
      get ASSETS() { assert.fail('Unexpected asset access') },
    })
    assert.equal(response.headers.get('Cache-Control'), 'no-store, no-transform')
    assert.match(response.headers.get('X-Robots-Tag'), /noindex/)
    assert.equal(response.headers.get('Referrer-Policy'), 'same-origin')
    assert.match(response.headers.get('Content-Security-Policy'), /default-src 'none'/)
    return response
  }
}

function post(value = password, headers = {}) {
  return {
    method: 'POST',
    headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', ...headers },
    body: new URLSearchParams({ password: value }),
  }
}

async function signIn(fetch) {
  const response = await fetch('/login', post())
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('Location'), '/')
  const cookie = response.headers.get('Set-Cookie')
  assert.match(cookie, /^__Host-/)
  for (const attribute of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) assert.ok(cookie.includes(attribute))
  assert.doesNotMatch(cookie, /Domain=/i)
  return cookie.split(';')[0]
}

test('only an authenticated root request gets the private HTML', async t => {
  const fetch = await fixture(t)
  assert.match(await (await fetch('/')).text(), /Sign in/)
  const cookie = await signIn(fetch)
  const headers = { Cookie: cookie }
  assert.equal(await (await fetch('/', { headers })).text(), html)
  for (const path of ['/payload.js', '/_worker.js', '/index.html', '/anything']) {
    for (const init of [undefined, { headers }]) {
      assert.equal((await fetch(path, init)).status, 404)
    }
  }
  const logout = await fetch('/logout', { ...post(), headers: { ...post().headers, ...headers } })
  assert.equal(logout.status, 303)
  assert.match(logout.headers.get('Set-Cookie'), /Max-Age=0/)
})

test('login and logout require the exact origin and reject cross-site metadata', async t => {
  const fetch = await fixture(t)
  for (const path of ['/login', '/logout']) {
    for (const headers of [{ Origin: 'null' }, { Origin: origin + ':8443' }, { 'Sec-Fetch-Site': 'same-site' }]) {
      assert.equal((await fetch(path, post(password, headers))).status, 403)
    }
    assert.equal((await fetch(path, { method: 'POST' })).status, 403)
  }
  const rejected = await fetch('/login', post('wrong'))
  assert.equal(rejected.status, 401)
  const feedback = await rejected.text()
  assert.match(feedback, /aria-invalid="true" aria-describedby="password-error"/)
  assert.match(feedback, /role="alert">Incorrect password\. Try again\./)
  assert.equal((await fetch('/login', post('x'.repeat(8192)))).status, 401)
})

test('session fails on tampering, a different host, key rotation or expiry', async t => {
  const fetch = await fixture(t)
  const cookie = await signIn(fetch)
  const separator = cookie.indexOf('=')
  const replacement = cookie[separator + 1] === 'A' ? 'B' : 'A'
  const tampered = cookie.slice(0, separator + 1) + replacement + cookie.slice(separator + 2)
  for (const [url, header] of [['/', tampered], ['https://other.example/', cookie], ['/', cookie + '; ' + cookie]]) {
    assert.match(await (await fetch(url, { headers: { Cookie: header } })).text(), /Sign in/)
  }
  const rotated = await fixture(t, { sessionKey: randomBytes(32).toString('hex') })
  assert.match(await (await rotated('/', { headers: { Cookie: cookie } })).text(), /Sign in/)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 8 * 60 * 60 * 1000)
  assert.match(await (await fetch('/', { headers: { Cookie: cookie } })).text(), /Sign in/)
})

test('invalid configuration and corrupted ciphertext fail closed', async t => {
  const invalid = await fixture(t, { sessionKey: '' })
  assert.equal((await invalid('/')).status, 503)
  const corrupt = Buffer.from(ciphertext)
  corrupt[corrupt.length - 1] ^= 1
  const fetch = await fixture(t, { sealed: corrupt.toString('base64') })
  const cookie = await signIn(fetch)
  assert.equal((await fetch('/', { headers: { Cookie: cookie } })).status, 503)
})
