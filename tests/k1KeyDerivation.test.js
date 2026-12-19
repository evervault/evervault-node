const crypto = require('crypto');
const { expect } = require('chai');
const { Encoding } = require('../lib/curves');

// The backend decrypts RFVC values (secp256k1, no metadata) with the raw ECDH secret, and S0lS values
// (secp256k1 with metadata, used for data roles) with the KDF output. Both must hold whatever order
// the values are encrypted in.
describe('secp256k1 key derivation', () => {
  const appKey = crypto.createECDH('secp256k1');
  appKey.generateKeys();
  const compressedAppKey = appKey.getPublicKey(null, 'compressed');

  const decode = (value) => Buffer.from(value, 'base64');

  const decrypt = (encrypted) => {
    const parts = encrypted.split(':');
    const version = parts[1];
    const [iv, ephemeral, payload] = parts.slice(-4, -1).map(decode);
    const secret = appKey.computeSecret(ephemeral);
    const ciphertext = payload.subarray(0, payload.length - 16);
    const tag = payload.subarray(payload.length - 16);

    let key = secret;
    let aad = null;
    if (version === 'S0lS') {
      const uncompressed = crypto.ECDH.convertKey(
        ephemeral,
        'secp256k1',
        undefined,
        'base64',
        'uncompressed'
      );
      key = crypto
        .createHash('sha256')
        .update(
          Buffer.concat([
            secret,
            Buffer.from([0, 0, 0, 1]),
            Encoding.encodePublicKey('secp256k1', uncompressed),
          ])
        )
        .digest();
      // The v2 AAD: string data type (0) and AAD version 0, the ephemeral key, then the app key.
      aad = Buffer.concat([Buffer.from([0]), ephemeral, compressedAppKey]);
    } else {
      expect(version).to.equal('RFVC');
    }

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    if (aad) decipher.setAAD(aad);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    if (version === 'RFVC') return plaintext.toString();
    return plaintext.subarray(2 + plaintext.readUInt16LE(0)).toString();
  };

  const encryptInOrder = async (values) => {
    const Evervault = require('../lib');
    const evervault = new Evervault(
      'app_00000000000',
      `pk:${compressedAppKey.toString('base64')}`
    );
    for (const [value, role] of values) {
      expect(decrypt(await evervault.encrypt(value, role))).to.equal(value);
    }
  };

  it('encrypts a value with a role after one without', () =>
    encryptInOrder([
      ['without role', null],
      ['with role', 'a-role'],
    ]));

  it('encrypts a value without a role after one with', () =>
    encryptInOrder([
      ['with role', 'a-role'],
      ['without role', null],
    ]));
});
