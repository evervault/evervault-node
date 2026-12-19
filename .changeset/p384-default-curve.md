---
'@evervault/sdk': major
---

Encrypt with P-384 (`secp384r1`) by default. Before, the default curve was `secp256k1`. Values encrypted with P-384 always include metadata, have a different version segment, and have a longer ephemeral key (66 base64 characters, not 44). Encrypted files use file version 4. To keep the earlier output, set the curve: `new Evervault(appId, apiKey, { curve: 'secp256k1' })`. Values that you encrypted before still decrypt.

If the API key is a public key (`pk:`), the default curve is the curve of that key: `secp384r1` for a 49-byte key, and `secp256k1`, as before, for a 33-byte key.

The constructor now throws `EvervaultError` for an unsupported curve. Before, it used `secp256k1`. `encrypt()` throws `EvervaultError` when the app's keys do not include a key for the curve.
