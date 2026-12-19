const http = require('http');
const https = require('https');
const chai = require('chai');
chai.use(require('sinon-chai'));
const { expect } = chai;
const axios = require('axios');
const { errors } = require('../lib/utils');
const proxyquire = require('proxyquire');
const { createProxyServer, createServer } = require('./utilities/mockServer');

const testApiKey =
  'ev:key:1:3bOqOkKrVFrk2Ps9yM1tHEi90CvZCjsGIihoyZncM9SdLoXQxknPPjwxiMLyDVYyX:cRhR9o:tCZFZV';
const testAppId = 'app_8022cc5a3073';
const testKey = 'legacy-key';
const testEcdhCageKey = 'AjLUS3L3KagQud+/3R1TnGQ2XSF763wFO9cd/6XgaW86';
const testEcdhP384CageKey =
  'Ahl1Bw8aiu9S442+b6yghBgFkrtGhk5K7cSSG+Z8r1pHl9YimQpquWQuRbD9Dse3VQ==';

describe('evervault client', () => {
  context('initializing the SDK', () => {
    it('should throw and error if app uuid is misconfigured', async () => {
      const Evervault = require('../lib');
      const test = () => new Evervault('', testApiKey);
      expect(test).to.throw(errors.EvervaultError);
    });

    it('should validate the api key', () => {
      const Evervault = require('../lib');
      const test = () => new Evervault(testAppId, '');
      expect(test).to.throw(errors.EvervaultError);
    });

    context('agent validation', () => {
      it('should throw if httpAgent is not an instance of http.Agent', () => {
        const Evervault = require('../lib');
        const test = () =>
          new Evervault(testAppId, testApiKey, { httpAgent: { fake: true } });
        expect(test).to.throw(
          errors.EvervaultError,
          'options.httpAgent must be an instance of http.Agent'
        );
      });

      it('should throw if httpsAgent is not an instance of https.Agent', () => {
        const Evervault = require('../lib');
        const test = () =>
          new Evervault(testAppId, testApiKey, {
            httpsAgent: { fake: true },
          });
        expect(test).to.throw(
          errors.EvervaultError,
          'options.httpsAgent must be an instance of https.Agent'
        );
      });

      it('should accept a valid http.Agent without throwing', () => {
        const Evervault = require('../lib');
        const test = () =>
          new Evervault(testAppId, testApiKey, {
            httpAgent: new http.Agent(),
          });
        expect(test).to.not.throw();
      });

      it('should accept a valid https.Agent without throwing', () => {
        const Evervault = require('../lib');
        const test = () =>
          new Evervault(testAppId, testApiKey, {
            httpsAgent: new https.Agent(),
          });
        expect(test).to.not.throw();
      });

      it('should accept both a valid http.Agent and https.Agent without throwing', () => {
        const Evervault = require('../lib');
        const test = () =>
          new Evervault(testAppId, testApiKey, {
            httpAgent: new http.Agent(),
            httpsAgent: new https.Agent(),
          });
        expect(test).to.not.throw();
      });
    });
  });

  context('calling methods that require api keys', () => {
    it('cannot decrypt without api key', async () => {
      const Evervault = require('../lib');

      const sdk = new Evervault(testAppId, null, { encryptionMode: true });

      try {
        await sdk.decrypt();
      } catch (error) {
        expect(error).to.be.instanceOf(errors.EvervaultError);
      }
    });

    it('cannot enable relay api key', async () => {
      const Evervault = require('../lib');

      const sdk = new Evervault(testAppId, null, { encryptionMode: true });

      try {
        await sdk.enableOutboundRelay();
      } catch (error) {
        expect(error).to.be.instanceOf(errors.EvervaultError);
      }
    });

    it('cannot enable enclaves', async () => {
      const Evervault = require('../lib');

      const sdk = new Evervault(testAppId, null, { encryptionMode: true });

      try {
        await sdk.enableEnclaves();
      } catch (error) {
        expect(error).to.be.instanceOf(errors.EvervaultError);
      }
    });

    it('cannot run a function', async () => {
      const Evervault = require('../lib');

      const sdk = new Evervault(testAppId, null, { encryptionMode: true });

      try {
        await sdk.run();
      } catch (error) {
        expect(error).to.be.instanceOf(errors.EvervaultError);
      }
    });

    it('cannot create a run token', async () => {
      const Evervault = require('../lib');

      const sdk = new Evervault(testAppId, null, { encryptionMode: true });

      try {
        await sdk.createRunToken();
      } catch (error) {
        expect(error).to.be.instanceOf(errors.EvervaultError);
      }
    });

    it('cannot create a https Agent', async () => {
      const Evervault = require('../lib');

      const sdk = new Evervault(testAppId, null, { encryptionMode: true });

      try {
        await sdk.createRelayHttpsAgent();
      } catch (error) {
        expect(error).to.be.instanceOf(errors.EvervaultError);
      }
    });

    it('cannot create a client side token', async () => {
      const Evervault = require('../lib');

      const sdk = new Evervault(testAppId, null, { encryptionMode: true });

      try {
        await sdk.createClientSideDecryptToken();
      } catch (error) {
        expect(error).to.be.instanceOf(errors.EvervaultError);
      }
    });
  });

  context('encrypting data', () => {
    let server;
    let Evervault;
    const testData = { test: 'Hello World' };

    before(() => {
      const handlers = [
        {
          url: '/keys',
          method: 'GET',
          responseStatusCode: 200,
          responseHeaders: { 'Content-Type': 'application/json' },
          responseBody: JSON.stringify({
            key: testKey,
            ecdhKey: testEcdhCageKey,
            ecdhP384Key: testEcdhP384CageKey,
          }),
        },
        {
          url: '/cages/key',
          method: 'GET',
          responseStatusCode: 200,
          responseHeaders: { 'Content-Type': 'application/json' },
          responseBody: JSON.stringify({
            key: testKey,
            ecdhKey: testEcdhCageKey,
            ecdhP384Key: testEcdhP384CageKey,
          }),
        },
      ];
      server = createServer(handlers);
      // rewiring is needed to set the config environment variables
      // there isn't a clean way to do this at runtime because of Node.js
      // module caching system.
      const config = require('../lib/config');
      config.http.baseUrl = `http://localhost:${server.address().port}`;
      EvervaultClient = proxyquire('../lib', { './config': config });
      Evervault = EvervaultClient;
    });

    after(() => {
      server.close();
    });

    it('should not encrypt data with invalid data role', async () => {
      const Evervault = require('../lib');
      sdk = new Evervault(testAppId, testApiKey);

      const test = async () => sdk.encrypt(testData, '00000000000000000000000');

      try {
        await test();
        expect.fail('Expected an error to be thrown');
      } catch (err) {
        expect(err).to.be.an('error');
        expect(err.message).to.equal(
          'The provided Data Role slug is invalid. The slug can be retrieved in the Evervault dashboard (Data Roles section).'
        );
      }
    });

    it('should encrypt data with P-384 by default', async () => {
      const sdk = new Evervault(testAppId, testApiKey);

      const res = await sdk.encrypt(testData);

      expect(res.test.startsWith('ev:TODOP384:')).to.equal(true);
    });

    it('should encrypt data with secp256k1 when it is the curve', async () => {
      const sdk = new Evervault(testAppId, testApiKey, { curve: 'secp256k1' });

      const res = await sdk.encrypt(testData);

      expect(res.test.substring(0, 7)).to.equal('ev:RFVC');
    });

    it('should encrypt data without and api key', async () => {
      const sdk = new Evervault(testAppId, null, { encryptionMode: true });

      const res = await sdk.encrypt(testData);

      expect(res.test.startsWith('ev:TODOP384:')).to.equal(true);
    });
  });

  context('decrypting data', () => {
    let server;
    let Evervault;

    before(() => {
      const handlers = [
        {
          url: '/cages/key',
          method: 'GET',
          responseStatusCode: 200,
          responseHeaders: { 'Content-Type': 'application/json' },
          responseBody: JSON.stringify({
            key: testKey,
            ecdhKey: testEcdhCageKey,
            ecdhP384Key: testEcdhP384CageKey,
          }),
        },
        {
          url: '/decrypt',
          method: 'POST',
          responseStatusCode: 200,
          responseHeaders: { 'Content-Type': 'application/json' },
          responseBody: JSON.stringify({
            data: 'Hello World',
          }),
        },
      ];
      server = createServer(handlers);
      // rewiring is needed to set the config environment variables
      // there isn't a clean way to do this at runtime because of Node.js
      // module caching system.
      const config = require('../lib/config');
      config.http.baseUrl = `http://localhost:${server.address().port}`;
      EvervaultClient = proxyquire('../lib', { './config': config });
      Evervault = EvervaultClient;
    });

    after(() => {
      server.close();
    });

    it('should decrypt data', async () => {
      const sdk = new Evervault(testAppId, testApiKey);
      const plaintext = 'Hello World';
      const ciphertext = await sdk.encrypt(plaintext);

      const plaintextResponse = await sdk.decrypt(ciphertext);

      expect(plaintextResponse).to.equal(plaintext);
    });
  });

  context('running a function', () => {
    let server;
    let Evervault;
    const functionName = 'test-function';

    before(() => {
      let handlers = [
        {
          url: '/cages/key',
          method: 'GET',
          responseStatusCode: 200,
          responseHeaders: { 'Content-Type': 'application/json' },
          responseBody: JSON.stringify({
            key: testKey,
            ecdhKey: testEcdhCageKey,
            ecdhP384Key: testEcdhP384CageKey,
          }),
        },
        {
          url: `/functions/${functionName}/runs`,
          method: 'POST',
          responseStatusCode: 200,
          responseHeaders: { 'Content-Type': 'application/json' },
          responseBody: JSON.stringify({
            id: 'func_run_b470a269a369',
            result: { test: 'data' },
            status: 'success',
          }),
        },
      ];
      server = createServer(handlers);
      // rewiring is needed to set the config environment variables
      // there isn't a clean way to do this at runtime because of Node.js
      // module caching system.
      const config = require('../lib/config');
      config.http.baseUrl = `http://localhost:${server.address().port}`;
      EvervaultClient = proxyquire('../lib', { './config': config });
      Evervault = EvervaultClient;
    });

    after(() => {
      server.close();
    });

    it('should run a function', async () => {
      const sdk = new Evervault(testAppId, testApiKey);
      const plaintext = { test: 'Hello World' };
      const ciphertext = await sdk.encrypt(plaintext);

      const functionResponse = await sdk.run(functionName, ciphertext);

      expect(functionResponse.id).to.not.be.undefined;
      expect(functionResponse.result).to.not.be.undefined;
      expect(functionResponse.status).to.equal('success');
    });
  });

  context('run token', () => {
    let server;
    let Evervault;
    const functionName = 'test-function';

    before(() => {
      let handlers = [
        {
          url: '/cages/key',
          method: 'GET',
          responseStatusCode: 200,
          responseHeaders: { 'Content-Type': 'application/json' },
          responseBody: JSON.stringify({
            key: testKey,
            ecdhKey: testEcdhCageKey,
            ecdhP384Key: testEcdhP384CageKey,
          }),
        },
        {
          url: `/v2/functions/${functionName}/run-token`,
          method: 'POST',
          responseStatusCode: 200,
          responseHeaders: { 'Content-Type': 'application/json' },
          responseBody: JSON.stringify({
            token: 'token',
          }),
        },
      ];
      server = createServer(handlers);
      // rewiring is needed to set the config environment variables
      // there isn't a clean way to do this at runtime because of Node.js
      // module caching system.
      const config = require('../lib/config');
      config.http.baseUrl = `http://localhost:${server.address().port}`;
      EvervaultClient = proxyquire('../lib', { './config': config });
      Evervault = EvervaultClient;
    });

    after(() => {
      server.close();
    });

    it('should create a run token', async () => {
      const sdk = new Evervault(testAppId, testApiKey);
      let runPayload = {
        data: { test: 'Hello World' },
      };
      const functionResponse = await sdk.createRunToken(
        functionName,
        runPayload
      );

      expect(functionResponse.token).to.equal('token');
    });
  });

  context('proxies a request', () => {
    let apiServer;
    let targetServer;
    let proxyServer;
    let Evervault;

    before(() => {
      const targetHandlers = [
        {
          url: '/',
          method: 'GET',
          responseStatusCode: 200,
          responseHeaders: { 'Content-Type': 'application/json' },
          responseBody: JSON.stringify({ success: true }),
        },
      ];

      targetServer = createServer(targetHandlers);

      const apiHandlers = [
        {
          url: '/v2/relay-outbound',
          method: 'GET',
          responseStatusCode: 200,
          responseHeaders: {
            'Content-Type': 'application/json',
            'x-poll-interval': 1,
          },
          responseBody: JSON.stringify({
            appUuid: 'app_5b849d3d269d',
            teamUuid: '2ef8d35ce668',
            strictMode: true,
            outboundDestinations: {
              [`localhost:${targetServer.address().port}`]: {
                id: 153,
                appUuid: 'app_5b849d3d269d',
                createdAt: '2022-10-07T10:14:18.597Z',
                updatedAt: '2022-10-07T10:14:18.597Z',
                deletedAt: null,
                routeSpecificFieldsToEncrypt: [],
                deterministicFieldsToEncrypt: [],
                encryptEmptyStrings: true,
                curve: 'secp256k1',
                uuid: 'outbound_destination_f0d7b61c8d52',
                destinationDomain: `localhost:${targetServer.address().port}`,
              },
            },
          }),
        },
      ];

      apiServer = createServer(apiHandlers);

      proxyServer = createProxyServer();
      // rewiring is needed to set the config environment variables
      // there isn't a clean way to do this at runtime because of Node.js
      // module caching system.
      EvervaultClient = require('../lib');
      const config = require('../lib/config');
      config.http.baseUrl = `http://localhost:${apiServer.address().port}`;
      config.http.tunnelHostname = `http://localhost:${
        proxyServer.address().port
      }`;
      Evervault = EvervaultClient;
    });

    after(() => {
      apiServer.close();
      targetServer.close();
      proxyServer.close();
    });

    it('should proxy a request to the target server', async () => {
      const sdk = new Evervault(testAppId, testApiKey);
      await sdk.enableOutboundRelay();

      const response = await axios.get(
        `http://localhost:${targetServer.address().port}`
      );

      const responseJson = response.data;
      expect(responseJson.success).to.be.true;
    });
  });
});
