import * as crypto from 'crypto';
import { Encoding } from '../curves';
import * as Datatypes from '../utils/datatypes';
import { errors } from '../utils';
import CRC32 from '../utils/crc32';
import type { CurveConfig } from '../types';

const PRIME256V1 = 'prime256v1';
const SECP256K1 = 'secp256k1';
const EV_FILE_IDENTIFIER_LENGTH = 6;
const FILE_VERSION_LENGTH = 1;
const FILE_OFFSET_LENGTH = 2;
const FILE_FLAGS_LENGTH = 1;

const generateBytes = (byteLength: number): Promise<Buffer> => {
  return new Promise((resolve, reject) =>
    crypto.randomBytes(byteLength, (err, buf) => {
      return err ? reject(err) : resolve(buf);
    })
  );
};

const DEFAULT_ENCRYPT_OPTIONS = {
  preserveObjectShape: true,
  fieldsToEncrypt: undefined as string[] | undefined,
};

type EncryptOptions = typeof DEFAULT_ENCRYPT_OPTIONS;

const Crypto = (config: CurveConfig) => {
  let MAX_FILE_SIZE_IN_BYTES = Number(config.maxFileSizeInMB) * 1024 * 1024;
  const _encryptObject = async (
    curve: string,
    ecdhTeamKey: any,
    ecdhPublicKey: any,
    derivedSecret: Buffer,
    data: any,
    role?: string | null,
    _options?: EncryptOptions
  ): Promise<any> => {
    return await _traverseObject(
      curve,
      ecdhTeamKey,
      ecdhPublicKey,
      derivedSecret,
      { ...data },
      role
    );
  };
  const _traverseObject = async (
    curve: string,
    ecdhTeamKey: any,
    ecdhPublicKey: any,
    derivedSecret: Buffer,
    data: any,
    role?: string | null
  ): Promise<any> => {
    if (Datatypes.isEncryptable(data)) {
      return await _encryptString(
        curve,
        ecdhTeamKey,
        ecdhPublicKey,
        derivedSecret,
        Datatypes.ensureString(data),
        Datatypes.getHeaderType(data),
        role
      );
    } else if (Datatypes.isObjectStrict(data)) {
      const encryptedObject = { ...data };
      for (let [key, value] of Object.entries(encryptedObject)) {
        encryptedObject[key] = await _traverseObject(
          curve,
          ecdhTeamKey,
          ecdhPublicKey,
          derivedSecret,
          value,
          role
        );
      }
      return encryptedObject;
    } else if (Datatypes.isArray(data)) {
      const encryptedArray: any[] = [...data];
      for (let [key, value] of Object.entries(encryptedArray)) {
        encryptedArray[key as any] = await _traverseObject(
          curve,
          ecdhTeamKey,
          ecdhPublicKey,
          derivedSecret,
          value,
          role
        );
      }
      return encryptedArray;
    } else {
      return data;
    }
  };

  const base64RemovePadding = (str: string): string => {
    return str.replace(/={1,2}$/, '');
  };

  const getSharedSecret = (
    ecdh: crypto.ECDH,
    publicKey: any,
    ephemeralPublicKey: any,
    curveName: string
  ): Buffer => {
    const secret = ecdh.computeSecret(Buffer.from(publicKey, 'base64'));
    const uncompressedKey = crypto.ECDH.convertKey(
      ephemeralPublicKey,
      curveName,
      'base64',
      'base64',
      'uncompressed'
    ) as string;
    const concatSecret = Buffer.concat([
      secret,
      Buffer.from([0x00, 0x00, 0x00, 0x01]),
      Encoding.encodePublicKey(curveName, uncompressedKey),
    ]);

    // TODO(P-384): confirm the KDF hash for P-384 with the backend. This uses SHA-256 for every curve.
    const hash = crypto.createHash('sha256');
    hash.update(concatSecret);
    return hash.digest();
  };

  function createV2Aad(
    dataType: string | undefined,
    hasDataPolicy: boolean,
    ephemeralPublicKeyBytes: Buffer,
    appPublicKeyBytes: Buffer
  ): Buffer {
    let dataTypeNumber = 0; // Default to String

    if (dataType === 'number') {
      dataTypeNumber = 1;
    } else if (dataType === 'boolean') {
      dataTypeNumber = 2;
    }

    if (!hasDataPolicy && !config.alwaysWithMetadata) {
      throw new Error(
        'This encryption version does not have a version number for AAD'
      );
    }
    const versionNumber = config.aadVersionNumber;

    const configByteSize = 1;
    const totalSize =
      configByteSize +
      ephemeralPublicKeyBytes.length +
      appPublicKeyBytes.length;
    const aad = Buffer.alloc(totalSize);

    // Set the configuration byte
    const b = 0x00 | (dataTypeNumber << 4) | versionNumber; // Node SDK doesn't support debug strings, so always start with 0x00
    aad[0] = b;

    // Copy ephemeral public key bytes into aad
    ephemeralPublicKeyBytes.copy(aad, configByteSize);

    // Copy application public key bytes into aad
    appPublicKeyBytes.copy(
      aad,
      configByteSize + ephemeralPublicKeyBytes.length
    );

    return aad;
  }

  const _encryptString = async (
    curve: string,
    ecdhTeamKey: any,
    ecdhPublicKey: any,
    derivedSecret: Buffer,
    str: any,
    datatype: string | undefined,
    role?: string | null
  ): Promise<string> => {
    const keyIv = await generateBytes(config.ivLength);
    const cipher = crypto.createCipheriv(
      config.cipherAlgorithm as crypto.CipherGCMTypes,
      derivedSecret,
      keyIv,
      {
        authTagLength: config.authTagLength,
      }
    ) as crypto.CipherGCM;
    const withMetadata = Boolean(role) || config.alwaysWithMetadata;
    if (withMetadata) {
      const aad = createV2Aad(
        datatype,
        true,
        Buffer.from(ecdhPublicKey, 'base64'),
        Buffer.from(ecdhTeamKey, 'base64')
      );
      cipher.setAAD(aad);
    } else if (curve === PRIME256V1) {
      cipher.setAAD(Buffer.from(ecdhTeamKey, 'base64'));
    }

    const result = buildCipherBuffer(str, role, withMetadata);

    const encryptedBuffer = Buffer.concat([
      cipher.update(result),
      cipher.final(),
      cipher.getAuthTag(),
    ]);

    return _format(
      datatype,
      keyIv.toString('base64'),
      ecdhPublicKey,
      encryptedBuffer.toString('base64'),
      withMetadata
    );
  };

  const buildEncodedMetadata = (
    role: string | null | undefined,
    encryptionTimestamp: number
  ): Buffer => {
    let buffer: number[] = [];

    // Binary representation of a fixed map with 2 or 3 items, followed by the key-value pairs.
    buffer.push(0x80 | (!role ? 2 : 3));

    if (role) {
      // `dr` (data role) => role_name
      // Binary representation for a fixed string of length 2, followed by `dr`
      buffer.push(0xa2);
      buffer.push(...'dr'.split('').map((c) => c.charCodeAt(0)));

      // Binary representation for a fixed string of role name length, followed by the role name itself.
      buffer.push(0xa0 | role.length);
      buffer.push(...role.split('').map((c) => c.charCodeAt(0)));
    }

    // "eo" (encryption origin) => 5 (Node SDK)
    // Binary representation for a fixed string of length 2, followed by `eo`
    buffer.push(0xa2);
    buffer.push(...'eo'.split('').map((c) => c.charCodeAt(0)));

    // Binary representation for the integer 5
    buffer.push(5);

    // "et" (encryption timestamp) => current time
    // Binary representation for a fixed string of length 2, followed by `et`
    buffer.push(0xa2);
    buffer.push(...'et'.split('').map((c) => c.charCodeAt(0)));

    // Binary representation for a 4-byte unsigned integer (uint 32), followed by the epoch time
    buffer.push(0xce);
    buffer.push((encryptionTimestamp >> 24) & 0xff);
    buffer.push((encryptionTimestamp >> 16) & 0xff);
    buffer.push((encryptionTimestamp >> 8) & 0xff);
    buffer.push(encryptionTimestamp & 0xff);

    return Buffer.from(buffer);
  };

  const buildCipherBuffer = (
    data: any,
    role?: string | null,
    withMetadata: boolean = Boolean(role)
  ): Buffer => {
    let result: Buffer;
    if (withMetadata) {
      const metadataBytes = buildEncodedMetadata(
        role,
        Math.floor(new Date().getTime() / 1000)
      );
      let offsetBuffer = Buffer.allocUnsafe(2);
      offsetBuffer.writeUInt16LE(metadataBytes.length);
      result = Buffer.concat([offsetBuffer, metadataBytes, Buffer.from(data)]);
    } else {
      result = Buffer.from(data);
    }
    return result;
  };

  const _evVersionPrefix = (role?: string | null | boolean): string =>
    role ? config.evVersionWithMetadata : config.evVersion;

  const _evEncryptedFileVersion = (): Buffer =>
    Buffer.from([config.fileVersionNumber]);

  const _format = (
    datatype: string | undefined = 'string',
    keyIv: string,
    ecdhPublicKey: any,
    encryptedData: string,
    withMetadata: boolean
  ): string => {
    return `ev:${_evVersionPrefix(withMetadata)}${
      datatype !== 'string' ? ':' + datatype : ''
    }:${base64RemovePadding(keyIv)}:${base64RemovePadding(
      ecdhPublicKey.toString('base64')
    )}:${base64RemovePadding(encryptedData)}:$`;
  };

  const _encryptBytes = (
    data: Buffer,
    setAuthData: boolean,
    derivedSecret: Buffer,
    ecdhTeamKey: any,
    keyIv: Buffer
  ): Buffer => {
    const cipher = crypto.createCipheriv(
      config.cipherAlgorithm as crypto.CipherGCMTypes,
      derivedSecret,
      keyIv,
      {
        authTagLength: config.authTagLength,
      }
    ) as crypto.CipherGCM;

    if (setAuthData) {
      cipher.setAAD(Buffer.from(ecdhTeamKey, 'base64'));
    }

    return Buffer.concat([
      cipher.update(data),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
  };

  const _encryptFile = async (
    curve: string,
    ecdhTeamKey: any,
    ecdhPublicKey: any,
    derivedSecret: Buffer,
    data: Buffer,
    role?: string | null
  ): Promise<Buffer> => {
    const fileSizeInBytes = data.length;
    if (role) {
      throw new errors.DataRolesNotSupportedError(
        "Data roles aren't supported for files"
      );
    }

    if (fileSizeInBytes > MAX_FILE_SIZE_IN_BYTES) {
      throw new errors.ExceededMaxFileSizeError(
        `File size must be less than ${config.maxFileSizeInMB}MB`
      );
    }
    const keyIv = await generateBytes(config.ivLength);

    const setAuthData = curve !== SECP256K1 || role ? true : false;
    const encryptedBuffer = _encryptBytes(
      data,
      setAuthData,
      derivedSecret,
      ecdhTeamKey,
      keyIv
    );

    return _formatFile(keyIv, ecdhPublicKey, encryptedBuffer);
  };

  // The offset of the encrypted data: 55 bytes for the 256-bit curves, 71 for P-384.
  const _calculateOffsetToData = (ecdhPublicKey: Buffer): Buffer => {
    const offset = Buffer.alloc(2);
    offset.writeUInt16LE(
      EV_FILE_IDENTIFIER_LENGTH +
        FILE_VERSION_LENGTH +
        FILE_OFFSET_LENGTH +
        ecdhPublicKey.length +
        config.ivLength +
        FILE_FLAGS_LENGTH
    );
    return offset;
  };

  const _formatFile = async (
    keyIv: Buffer,
    ecdhPublicKey: any,
    encryptedData: Buffer
  ): Promise<Buffer> => {
    const evEncryptedFileIdentifier = Buffer.from([
      0x25, 0x45, 0x56, 0x45, 0x4e, 0x43,
    ]);

    const versionNumber = _evEncryptedFileVersion();
    const offsetToData = _calculateOffsetToData(Buffer.from(ecdhPublicKey));
    const flags = Buffer.from([0x00]);

    const fileHeaders = Buffer.concat([
      evEncryptedFileIdentifier,
      versionNumber,
      offsetToData,
      Buffer.from(ecdhPublicKey),
      Buffer.from(keyIv),
      flags,
    ]);

    let fileContents = Buffer.concat([fileHeaders, Buffer.from(encryptedData)]);

    const crc32Hash = CRC32(fileContents);

    const crc32HashBytes = Buffer.alloc(4);
    crc32HashBytes.writeInt32LE(crc32Hash);

    return Buffer.concat([fileContents, crc32HashBytes]);
  };

  const encrypt = async (
    curve: string,
    ecdhTeamKey: any,
    ecdhPublicKey: any,
    derivedSecret: Buffer,
    data: any,
    role: string | null | undefined = undefined,
    options: EncryptOptions = DEFAULT_ENCRYPT_OPTIONS
  ): Promise<any> => {
    if (!Datatypes.isDefined(data)) {
      throw new Error('Data must not be undefined');
    }

    if (Datatypes.isBuffer(data)) {
      return await _encryptFile(
        curve,
        ecdhTeamKey,
        ecdhPublicKey,
        derivedSecret,
        data,
        role
      );
    } else if (Datatypes.isObjectStrict(data)) {
      return await _encryptObject(
        curve,
        ecdhTeamKey,
        ecdhPublicKey,
        derivedSecret,
        data,
        role,
        options
      );
    } else if (Datatypes.isArray(data)) {
      return await _traverseObject(
        curve,
        ecdhTeamKey,
        ecdhPublicKey,
        derivedSecret,
        [...data],
        role
      );
    } else if (Datatypes.isEncryptable(data)) {
      return await _encryptString(
        curve,
        ecdhTeamKey,
        ecdhPublicKey,
        derivedSecret,
        Datatypes.ensureString(data),
        Datatypes.getHeaderType(data),
        role
      );
    } else {
      throw new Error("Data supplied isn't encryptable");
    }
  };

  return {
    encrypt,
    getSharedSecret,
    generateBytes,
    buildCipherBuffer,
    buildEncodedMetadata,
  };
};

export default Crypto;
