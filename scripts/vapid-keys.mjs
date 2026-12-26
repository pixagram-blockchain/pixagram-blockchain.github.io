#!/usr/bin/env node
// Makes the key pair the Worker signs its push notifications with (VAPID,
// RFC 8292), and says where each half goes. Run once:
//
//   node scripts/vapid-keys.mjs
//
// Nothing is written anywhere: the two keys are printed, once. The private
// key is a secret. Whoever has it can send notifications to every device
// subscribed with the public one, so it belongs in the Worker's secrets and
// nowhere else, least of all in the repository.
//
// Making a new pair later means every device has to subscribe again: a
// browser's subscription is tied to the public key it was made with. The app
// does it by itself the next time its owner opens Settings → Notifications
// and switches them on, but until then that device gets nothing.
//
// The format is the one of every Web Push tool (`web-push generate-vapid-keys`
// prints the same): base64url, the public key as the 65 bytes of an
// uncompressed P-256 point, the private key as its 32-byte scalar.

import { webcrypto } from "node:crypto";

const b64u = (bytes) => Buffer.from(bytes).toString("base64url");

const pair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const publicKey = b64u(await webcrypto.subtle.exportKey("raw", pair.publicKey));
const privateKey = (await webcrypto.subtle.exportKey("jwk", pair.privateKey)).d;

console.log(`
Public key   (worker/wrangler.jsonc → "vars" → "VAPID_PUBLIC_KEY"; commit it)

  ${publicKey}

Private key  (a secret: never in a file of the repository)

  ${privateKey}

Give it to the Worker, from the worker/ folder:

  npx wrangler secret put VAPID_PRIVATE_KEY

and paste the private key when asked. To run the Worker on this machine
(npx wrangler dev), put it in worker/.dev.vars, which git ignores:

  VAPID_PRIVATE_KEY=${privateKey}

Then deploy (push to main, or npx wrangler deploy). docs/PUSH.md has the rest.
`);
