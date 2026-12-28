import { sealed, passwordDigest, sessionKey } from './payload.js'

const encoder = new TextEncoder()
const cookieName = '__Host-private-home'
const lifetime = 8 * 60 * 60
const cookieOptions = 'Path=/; Secure; HttpOnly; SameSite=Strict'
const hexKey = /^[0-9a-f]{64}$/
function loginPage(invalid = false) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${invalid ? 'Incorrect password — Sign in' : 'Sign in'}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: #f6f6f4;
      color: #20201f;
      font: 1rem/1.5 "Helvetica Neue", Helvetica, Arial, sans-serif;
    }
    main { width: min(100% - 3rem, 20rem); margin: clamp(4rem, 18vh, 12rem) auto 3rem; }
    h1 { margin: 0 0 1.75rem; font-size: 2rem; line-height: 1.15; letter-spacing: -.035em; }
    label { display: block; margin-bottom: .375rem; font-weight: 500; }
    input, button { border-radius: 2px; font: inherit; }
    input { display: block; width: 100%; border: 1px solid #777774; padding: .625rem .75rem; }
    button { margin-top: 1rem; padding: .625rem 1rem; border: 0; background: #252524; color: #fff; cursor: pointer; }
    button:hover { background: #40403e; }
    :focus-visible { outline: 2px solid #20201f; outline-offset: 3px; }
    [aria-invalid="true"] { border-color: #942f28; }
    #password-error { margin: .5rem 0 0; color: #942f28; }
  </style>
</head>
<body>
  <main>
    <h1>Sign in</h1>
    <form action="/login" method="post">
      <label for="password">Password</label>
      <input id="password" type="password" name="password" autocomplete="current-password" required${invalid ? ' aria-invalid="true" aria-describedby="password-error" autofocus' : ''}>
      ${invalid ? '<p id="password-error" role="alert">Incorrect password. Try again.</p>' : ''}
      <button type="submit">Sign in</button>
    </form>
  </main>
</body>
</html>`
}

function respond(body, status = 200, headers) {
  const response = new Response(body, { status, headers })
  response.headers.set('Content-Type', 'text/html; charset=utf-8')
  response.headers.set('Cache-Control', 'no-store, no-transform')
  response.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive')
  response.headers.set('X-Content-Type-Options', 'nosniff')
  response.headers.set('Referrer-Policy', 'same-origin')
  response.headers.set('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data: blob:; frame-src 'self' about:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
  return response
}

function unhex(value) {
  return Uint8Array.from(value.match(/../g), pair => parseInt(pair, 16))
}

function aesKey(bytes, usage) {
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, [usage])
}

function sessionParameters(url, iv) {
  return { name: 'AES-GCM', iv, additionalData: encoder.encode('home-session-v1:' + url.origin) }
}

async function makeSession(url, contentKey) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const message = new Uint8Array(40)
  new DataView(message.buffer).setBigUint64(0, BigInt(Math.floor(Date.now() / 1000) + lifetime))
  message.set(new Uint8Array(contentKey), 8)
  const key = await aesKey(unhex(sessionKey), 'encrypt')
  const ciphertext = await crypto.subtle.encrypt(sessionParameters(url, iv), key, message)
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(ciphertext)))
}

async function readSession(request, url) {
  const cookies = (request.headers.get('Cookie') ?? '').split(';').map(part => part.trim())
  const matches = cookies.filter(part => part.startsWith(cookieName + '='))
  if (matches.length !== 1) return null
  const value = matches[0].slice(cookieName.length + 1)
  if (!/^[A-Za-z0-9+/]{90}[AEIMQUYcgkosw048]=$/.test(value)) return null
  const bytes = Uint8Array.from(atob(value), char => char.charCodeAt(0))
  const key = await aesKey(unhex(sessionKey), 'decrypt')
  let message
  try {
    message = await crypto.subtle.decrypt(sessionParameters(url, bytes.subarray(0, 12)), key, bytes.subarray(12))
  } catch {
    return null
  }
  const expiry = new DataView(message).getBigUint64(0)
  if (expiry <= BigInt(Math.floor(Date.now() / 1000))) return null
  return new Uint8Array(message, 8)
}

async function readPassword(request) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded' || !request.body) return null
  const reader = request.body.getReader()
  const buffer = new Uint8Array(8192)
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (size + value.length > buffer.length) {
      await reader.cancel()
      return null
    }
    buffer.set(value, size)
    size += value.length
  }
  const passwords = new URLSearchParams(new TextDecoder().decode(buffer.subarray(0, size))).getAll('password')
  return passwords.length === 1 && passwords[0] ? passwords[0] : null
}

async function validPassword(password) {
  // Use the runtime's HMAC verification for a constant-time digest comparison.
  const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
  const expected = await crypto.subtle.sign('HMAC', key, unhex(passwordDigest))
  const candidate = await crypto.subtle.digest('SHA-256', encoder.encode(password))
  return crypto.subtle.verify('HMAC', key, expected, candidate)
}

async function openHome(contentKey) {
  const bytes = Uint8Array.fromBase64
    ? Uint8Array.fromBase64(sealed)
    : Uint8Array.from(atob(sealed), char => char.charCodeAt(0))
  const key = await aesKey(contentKey, 'decrypt')
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12))
  return new Blob([plaintext]).stream().pipeThrough(new DecompressionStream('gzip'))
}

export default {
  async fetch(request) {
    try {
      const url = new URL(request.url)
      if (url.protocol !== 'https:') return respond('HTTPS required', 403)
      if (!hexKey.test(passwordDigest) || !hexKey.test(sessionKey) || passwordDigest === sessionKey || typeof sealed !== 'string' || !sealed) {
        return respond('Unavailable', 503)
      }
      if (request.method === 'GET' && url.pathname === '/') {
        const contentKey = await readSession(request, url)
        return respond(contentKey ? await openHome(contentKey) : loginPage())
      }
      if (request.method === 'POST' && (url.pathname === '/login' || url.pathname === '/logout')) {
        const fetchSite = request.headers.get('Sec-Fetch-Site')
        if (request.headers.get('Origin') !== url.origin || (fetchSite !== null && fetchSite !== 'same-origin')) {
          return respond('Forbidden', 403)
        }
        if (url.pathname === '/logout') {
          return respond(null, 303, { Location: '/', 'Set-Cookie': cookieName + '=; Max-Age=0; ' + cookieOptions })
        }
        const password = await readPassword(request)
        if (!password || !(await validPassword(password))) return respond(loginPage(true), 401)
        const contentKey = await crypto.subtle.digest('SHA-256', encoder.encode('home-content-v1:' + password))
        const session = await makeSession(url, contentKey)
        return respond(null, 303, { Location: '/', 'Set-Cookie': cookieName + '=' + session + '; Max-Age=' + lifetime + '; ' + cookieOptions })
      }
      return respond('Not found', 404)
    } catch {
      return respond('Unavailable', 503)
    }
  }
}
