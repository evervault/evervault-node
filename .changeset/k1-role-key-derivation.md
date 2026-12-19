---
"@evervault/sdk": patch
---

Fix secp256k1 values that mix data roles. The client cached one AES key for every value, so a value with a data role after one without (or the reverse) was encrypted with the wrong key, and Evervault could not decrypt it.
