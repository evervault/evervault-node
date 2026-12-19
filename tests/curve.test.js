const crypto = require('crypto');
const { expect } = require('chai');
const proxyquire = require('proxyquire');
const { errors } = require('../lib/utils');
const { createServer } = require('./utilities/mockServer');

// These tests decrypt the SDK's output with Node's crypto module, without the SDK's crypto code. The KDF input is
// the ephemeral key in a SubjectPublicKeyInfo with explicit curve parameters. These prefixes are from
// `openssl ec -pubout -param_enc explicit -outform DER`, not from the SDK's curve constants.
const EXPLICIT_SPKI_PREFIXES = {
  secp256k1: Buffer.from(
    '308201333081ec06072a8648ce3d02013081e0020101302c06072a8648ce3d0101022100' +
      'fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f30440420' +
      '000000000000000000000000000000000000000000000000000000000000000004200000' +
      '00000000000000000000000000000000000000000000000000000000000704410479be66' +
      '7ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798483ada7726a3c4' +
      '655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8022100ffffffffffffffff' +
      'fffffffffffffffebaaedce6af48a03bbfd25e8cd0364141020101034200',
    'hex'
  ),
  prime256v1: Buffer.from(
    '3082014b3082010306072a8648ce3d02013081f7020101302c06072a8648ce3d01010221' +
      '00ffffffff00000001000000000000000000000000ffffffffffffffffffffffff305b04' +
      '20ffffffff00000001000000000000000000000000fffffffffffffffffffffffc04205a' +
      'c635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b031500c49d' +
      '360886e704936a6678e1139d26b7819f7e900441046b17d1f2e12c4247f8bce6e563a440' +
      'f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33' +
      '576b315ececbb6406837bf51f5022100ffffffff00000000ffffffffffffffffbce6faad' +
      'a7179e84f3b9cac2fc632551020101034200',
    'hex'
  ),
  secp384r1: Buffer.from(
    '308201cc3082016406072a8648ce3d020130820157020101303c06072a8648ce3d010102' +
      '3100fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffeffff' +
      'ffff0000000000000000ffffffff307b0430ffffffffffffffffffffffffffffffffffff' +
      'fffffffffffffffffffffffffffeffffffff0000000000000000fffffffc0430b3312fa7' +
      'e23ee7e4988e056be3f82d19181d9c6efe8141120314088f5013875ac656398d8a2ed19d' +
      '2a85c8edd3ec2aef031500a335926aa319a27a1d00896a6773a4827acdac73046104aa87' +
      'ca22be8b05378eb1c71ef320ad746e1d3b628ba79b9859f741e082542a385502f25dbf55' +
      '296c3a545e3872760ab73617de4a96262c6f5d9e98bf9292dc29f8f41dbd289a147ce9da' +
      '3113b5f0b8c00a60b1ce1d7e819d7a431d7c90ea0e5f023100ffffffffffffffffffffff' +
      'ffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc529' +
      '73020101036200',
    'hex'
  ),
};
// TODO(P-384): 'TODOP384', 2 and 0x04 are placeholders. Keep them the same as in lib/config.ts.
const FORMATS = {
  secp256k1: { version: 'S0lS', aadVersion: 0, fileVersion: 0x02 },
  prime256v1: { version: 'QkTC', aadVersion: 1, fileVersion: 0x03 },
  secp384r1: { version: 'TODOP384', aadVersion: 2, fileVersion: 0x04 },
};
const KEY_FIELDS = {
  secp256k1: 'ecdhKey',
  prime256v1: 'ecdhP256Key',
  secp384r1: 'ecdhP384Key',
};
const CURVES = Object.keys(FORMATS);

const testApiKey =
  'ev:key:1:3bOqOkKrVFrk2Ps9yM1tHEi90CvZCjsGIihoyZncM9SdLoXQxknPPjwxiMLyDVYyX:cRhR9o:tCZFZV';
const testAppId = 'app_8022cc5a3073';

const appKeys = Object.fromEntries(
  CURVES.map((curve) => {
    const ecdh = crypto.createECDH(curve);
    ecdh.generateKeys();
    return [curve, ecdh];
  })
);

const compressedAppKey = (curve) =>
  appKeys[curve].getPublicKey(null, 'compressed');

const fromStripped = (value) => Buffer.from(value, 'base64');

const aesKey = (curve, ephemeralCompressed) => {
  const shared = appKeys[curve].computeSecret(ephemeralCompressed);
  const uncompressed = crypto.ECDH.convertKey(
    ephemeralCompressed,
    curve,
    undefined,
    undefined,
    'uncompressed'
  );
  return crypto
    .createHash('sha256')
    .update(
      Buffer.concat([
        shared,
        Buffer.from([0, 0, 0, 1]),
        EXPLICIT_SPKI_PREFIXES[curve],
        uncompressed,
      ])
    )
    .digest();
};

const openGcm = (key, iv, payload, aad) => {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(payload.subarray(-16));
  decipher.setAAD(aad);
  return Buffer.concat([
    decipher.update(payload.subarray(0, -16)),
    decipher.final(),
  ]);
};

// Decrypts a string value (datatype 0) that was encrypted with metadata.
const decryptString = (curve, encrypted) => {
  const parts = encrypted.split(':');
  expect(parts).to.have.length(6);
  expect(parts[1]).to.equal(FORMATS[curve].version);
  const [iv, ephemeral, payload] = parts.slice(2, 5).map(fromStripped);
  const aad = Buffer.concat([
    Buffer.from([FORMATS[curve].aadVersion]),
    ephemeral,
    compressedAppKey(curve),
  ]);
  const plaintext = openGcm(aesKey(curve, ephemeral), iv, payload, aad);
  return plaintext.subarray(2 + plaintext.readUInt16LE(0)).toString('utf8');
};

const decryptFile = (curve, encrypted) => {
  expect(encrypted.subarray(0, 6).toString()).to.equal('%EVENC');
  expect(encrypted[6]).to.equal(FORMATS[curve].fileVersion);
  const keyLength = compressedAppKey(curve).length;
  const offset = encrypted.readUInt16LE(7);
  expect(offset).to.equal(6 + 1 + 2 + keyLength + 12 + 1);
  const ephemeral = encrypted.subarray(9, 9 + keyLength);
  const iv = encrypted.subarray(9 + keyLength, offset - 1);
  return openGcm(
    aesKey(curve, ephemeral),
    iv,
    encrypted.subarray(offset, -4),
    compressedAppKey(curve)
  );
};

describe('curves', () => {
  let server;
  let Evervault;
  let keysResponse;

  before(() => {
    server = createServer([
      {
        url: '/cages/key',
        method: 'GET',
        responseStatusCode: 200,
        responseHeaders: { 'Content-Type': 'application/json' },
        get responseBody() {
          return JSON.stringify(keysResponse);
        },
      },
    ]);
    const config = require('../lib/config');
    config.http.baseUrl = `http://localhost:${server.address().port}`;
    Evervault = proxyquire('../lib', { './config': config });
  });

  beforeEach(() => {
    keysResponse = Object.fromEntries(
      CURVES.map((curve) => [
        KEY_FIELDS[curve],
        compressedAppKey(curve).toString('base64'),
      ])
    );
  });

  after(() => {
    server.close();
  });

  it('encrypts with secp384r1 by default, with metadata and without a role', async () => {
    const sdk = new Evervault(testAppId, testApiKey);
    const encrypted = await sdk.encrypt('Big Secret');
    expect(decryptString('secp384r1', encrypted)).to.equal('Big Secret');
  });

  CURVES.forEach((curve) => {
    it(`encrypts strings with a role with ${curve}`, async () => {
      const sdk = new Evervault(testAppId, testApiKey, { curve });
      const encrypted = await sdk.encrypt('Big Secret', 'a-role');
      expect(decryptString(curve, encrypted)).to.equal('Big Secret');
    });
  });

  ['prime256v1', 'secp384r1'].forEach((curve) => {
    it(`encrypts files with ${curve}`, async () => {
      const sdk = new Evervault(testAppId, testApiKey, { curve });
      const encrypted = await sdk.encrypt(Buffer.from([0, 1, 3]));
      expect(decryptFile(curve, encrypted)).to.deep.equal(
        Buffer.from([0, 1, 3])
      );
    });
  });

  it('fails when the app has no key for the curve', async () => {
    delete keysResponse.ecdhP384Key;
    const sdk = new Evervault(testAppId, testApiKey);
    try {
      await sdk.encrypt('Big Secret');
      expect.fail('Expected an error to be thrown');
    } catch (err) {
      expect(err).to.be.instanceOf(errors.EvervaultError);
      expect(err.message).to.contain('do not include a secp384r1 key');
    }
  });

  it('rejects an unsupported curve', () => {
    expect(
      () => new Evervault(testAppId, testApiKey, { curve: 'secp521r1' })
    ).to.throw(errors.EvervaultError, 'The curve must be one of');
  });

  context('with a public key as the API key', () => {
    const pk = (curve) => `pk:${compressedAppKey(curve).toString('base64')}`;

    it('uses secp384r1 for a P-384 key', async () => {
      const sdk = new Evervault(testAppId, pk('secp384r1'));
      const encrypted = await sdk.encrypt('Big Secret', 'a-role');
      expect(decryptString('secp384r1', encrypted)).to.equal('Big Secret');
    });

    it('uses secp256k1 for a 33-byte key without the curve option', async () => {
      const sdk = new Evervault(testAppId, pk('secp256k1'));
      const encrypted = await sdk.encrypt('Big Secret', 'a-role');
      expect(decryptString('secp256k1', encrypted)).to.equal('Big Secret');
    });

    it('uses prime256v1 for a 33-byte key when it is the curve', async () => {
      const sdk = new Evervault(testAppId, pk('prime256v1'), {
        curve: 'prime256v1',
      });
      const encrypted = await sdk.encrypt('Big Secret', 'a-role');
      expect(decryptString('prime256v1', encrypted)).to.equal('Big Secret');
    });

    it('rejects a key that does not match the curve', () => {
      expect(
        () => new Evervault(testAppId, pk('prime256v1'), { curve: 'secp384r1' })
      ).to.throw(errors.EvervaultError, 'is 33 bytes');
    });
  });
});
