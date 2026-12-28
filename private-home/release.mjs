import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { isUtf8 } from 'node:buffer';

const maxBytes = 700 * 1024;
// Leave room for GitHub CLI sealed-box and base64 expansion.
const chunkSize = 35000;
const sha = (value) => createHash('sha256').update(value).digest();
const chunkName = (i) => 'HOME_PART_' + String(i).padStart(2, '0');

export function prepare(html, password) {
  if (!isUtf8(html) || !/<(?:!doctype\s+html|html)\b/i.test(html.toString())) {
    throw Error('Expected UTF-8 HTML');
  }
  const compressed = gzipSync(html, { level: 9 });
  if (compressed.length > maxBytes) throw Error('Compressed HTML exceeds 700 KiB');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sha('home-content-v1:' + password), iv);
  const sealed = Buffer.concat([iv, cipher.update(compressed), cipher.final(), cipher.getAuthTag()]).toString(
    'base64',
  );
  const passwordDigest = sha(password).toString('hex');
  const sessionKey = randomBytes(32).toString('hex');
  const parts = {};
  const count = Math.ceil(sealed.length / chunkSize);
  for (let i = 0; i < count; i++) {
    parts[chunkName(i)] = sealed.slice(i * chunkSize, (i + 1) * chunkSize);
  }
  const checksum = sha(sealed + passwordDigest + sessionKey).toString('hex');
  parts.HOME_MANIFEST = JSON.stringify({ version: 1, count, passwordDigest, sessionKey, checksum });
  return parts;
}

export function unpack(parts) {
  const { version, count, passwordDigest, sessionKey, checksum } = JSON.parse(parts.HOME_MANIFEST);
  const hex = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
  if (
    version !== 1 ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 28 ||
    !hex(passwordDigest) ||
    !hex(sessionKey)
  )
    throw Error('Invalid manifest');
  let sealed = '';
  for (let i = 0; i < count; i++) {
    const part = parts[chunkName(i)];
    if (
      typeof part !== 'string' ||
      !part ||
      part.length > chunkSize ||
      (i < count - 1 && part.length !== chunkSize)
    )
      throw Error('Missing or incomplete part');
    sealed += part;
  }
  const bytes = Buffer.from(sealed, 'base64');
  if (
    bytes.length <= 28 ||
    bytes.length > maxBytes + 28 ||
    bytes.toString('base64') !== sealed ||
    sha(sealed + passwordDigest + sessionKey).toString('hex') !== checksum
  ) {
    throw Error('Release integrity check failed');
  }
  return { sealed, passwordDigest, sessionKey };
}
