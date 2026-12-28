// Only accept Wrangler's confirmed-success line. Never echo raw deployment output.
let output = '';
for await (const chunk of process.stdin.setEncoding('utf8')) output += chunk;
const hosts = [
  ...output.matchAll(
    /^✨ Deployment complete! Take a peek over at https:\/\/([a-f0-9]{8}\.bens-field-notes\.pages\.dev)\/?\r?$/gm,
  ),
];
if (hosts.length !== 1) {
  console.error('Could not confirm a unique deployment. Check Pages before retrying.');
  process.exitCode = 1;
} else {
  console.log(hosts[0][1]);
}
