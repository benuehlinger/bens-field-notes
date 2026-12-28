import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Synthetic</title>
<h1>Synthetic private fixture</h1>
<img alt="test" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">
<iframe srcdoc="<p>Nested document</p>"></iframe>
<a download="sample.txt" href="data:text/plain,example">Download</a>
<form method="post" action="/logout"><button>Log out</button></form>
<script>document.body.dataset.ready = "yes"</script>
<!--${randomBytes(119500).toString('base64')}--></html>`;
writeFileSync(process.argv[2], html, { flag: 'wx', mode: 0o600 });
console.log('Synthetic gzip bytes', gzipSync(html, { level: 9 }).length);
