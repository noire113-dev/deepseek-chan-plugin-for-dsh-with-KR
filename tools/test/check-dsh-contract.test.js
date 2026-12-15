import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import {
  DEFAULT_CONTRACT,
  checkContract,
  extractTarFile,
  parseRemoteDescriptors,
} from '../check-dsh-contract.mjs';

const pluginManagerSource = `
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info';
import { z } from 'zod';

// A comment mentioning createTypertRemoteInfo({ fake: true }) and { braces }
export const TYPERT_REMOTE = createTypertRemoteInfo({
  package: '@deepseek-ai/dsh-plugin-manager',
  methods: {
    /* block comment { 'pluginManager/fake': { parameters: [] } } */
    'pluginManager/listBundles': {
      service: 'pluginManager',
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'options',
          description: "string with braces { } and 'single' and \\"double\\" quotes",
          acceptsUndefined: true,
          codec: {
            id: 'options',
            jsonSchema: {
              "type": "object",
              "properties": {
                "all": { "type": "boolean" }
              }
            }
          }
        }
      ],
      result: { codec: { jsonSchema: { "type": "array", "items": { "type": "object" } } } }
    },
    'pluginManager/installBundle': {
      service: 'pluginManager',
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'bundlePath',
          acceptsUndefined: false,
          note: \`template { value: "}" } \${'inner }'} ok\`,
          codec: { jsonSchema: { "type": "string", "description": "path with } brace" } }
        },
        {
          name: 'options',
          acceptsUndefined: true,
          codec: {
            jsonSchema: {
              "type": "object",
              "properties": {
                "enabled": { "type": "boolean" },
                "requestId": { "type": "string" },
                "note": { "type": "string", "description": "template \${notReal} {x}" }
              },
              "required": ["enabled"]
            }
          }
        }
      ]
    },
    'pluginManager/removeBundle': {
      service: 'pluginManager',
      invocation: { kind: 'direct' },
      parameters: [
        { name: 'bundleId', acceptsUndefined: false, codec: { jsonSchema: { "type": "string" } } }
      ]
    },
    'pluginManager/waitForInstall': {
      service: 'pluginManager',
      invocation: { kind: 'direct' },
      parameters: [
        { name: 'requestId', acceptsUndefined: false, codec: { jsonSchema: { "type": "string" } } }
      ]
    },
    'pluginManager/ping': {
      service: 'pluginManager',
      invocation: { kind: 'direct' },
      parameters: []
    }
  }
}, z);
`;

const settingsSource = `
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info';
import { z } from 'zod';

export const TYPERT_REMOTE = createTypertRemoteInfo({
  package: '@deepseek-ai/dsh-api-settings-controller',
  methods: {
    'credentials/describe': {
      service: 'credentials',
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'providerId',
          codec: { jsonSchema: { "type": "string", "title": "Provider" } }
        }
      ]
    },
    'credentials/set': {
      service: 'credentials',
      invocation: { kind: 'direct' },
      parameters: [
        { name: 'providerId', acceptsUndefined: false, codec: { jsonSchema: { "type": "string" } } },
        {
          name: 'secret',
          acceptsUndefined: true,
          codec: {
            jsonSchema: {
              "type": "object",
              "properties": { "value": { "type": "string" } }
            }
          }
        }
      ]
    },
    'credentials/directSchema': {
      service: 'credentials',
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'raw',
          acceptsUndefined: false,
          jsonSchema: { "type": "object", "properties": { "token": { "type": "string" } } }
        }
      ]
    }
  }
}, z);
`;

function parseSources() {
  return {
    '@deepseek-ai/dsh-plugin-manager': parseRemoteDescriptors(pluginManagerSource),
    '@deepseek-ai/dsh-api-settings-controller': parseRemoteDescriptors(settingsSource),
  };
}

function writeOctal(header, offset, length, value) {
  const octal = value.toString(8).padStart(length - 1, '0');
  header.write(octal, offset, length - 1, 'ascii');
  header[offset + length - 1] = 0;
}

function createTarHeader(name, size, options = {}) {
  const header = Buffer.alloc(512, 0);
  const prefix = options.prefix ?? '';
  const type = options.type ?? '0';
  const nameBuf = Buffer.from(name, 'utf8');
  const prefixBuf = Buffer.from(prefix, 'utf8');
  assert.ok(nameBuf.length <= 100, 'tar entry name too long');
  assert.ok(prefixBuf.length <= 155, 'tar entry prefix too long');

  nameBuf.copy(header, 0);
  writeOctal(header, 100, 8, 0o644);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  if (options.spaceTerminatedSize) header[135] = 0x20;
  writeOctal(header, 136, 12, options.mtime ?? 1700000000);
  header.fill(0x20, 148, 156);
  header[156] = type.charCodeAt(0);
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  if (prefix) prefixBuf.copy(header, 345);

  let sum = 0;
  for (const byte of header) sum += byte;
  const checksum = sum.toString(8).padStart(6, '0');
  header.write(`${checksum}\0 `, 148, 8, 'ascii');
  return header;
}

function createTarGz(entries) {
  const chunks = [];
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '', 'utf8');
    chunks.push(createTarHeader(entry.name, data.length, { prefix: entry.prefix, type: entry.type, spaceTerminatedSize: entry.spaceTerminatedSize }));
    chunks.push(data);
    const padding = (512 - (data.length % 512)) % 512;
    if (padding) chunks.push(Buffer.alloc(padding, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(chunks));
}

test('parseRemoteDescriptors parses realistic DSH remote client source', () => {
  const descriptors = parseRemoteDescriptors(pluginManagerSource);

  assert.deepEqual(Object.keys(descriptors).sort(), [
    'pluginManager/installBundle',
    'pluginManager/listBundles',
    'pluginManager/ping',
    'pluginManager/removeBundle',
    'pluginManager/waitForInstall',
  ]);

  const { parameters: listParams } = descriptors['pluginManager/listBundles'];
  assert.equal(listParams.length, 1);
  assert.equal(listParams[0].name, 'options');
  assert.equal(listParams[0].acceptsUndefined, true);
  assert.deepEqual(listParams[0].jsonSchema, {
    type: 'object',
    properties: { all: { type: 'boolean' } },
  });

  const installParams = descriptors['pluginManager/installBundle'].parameters;
  assert.equal(installParams.length, 2);
  assert.equal(installParams[0].name, 'bundlePath');
  assert.equal(installParams[0].acceptsUndefined, false);
  assert.deepEqual(installParams[0].jsonSchema, {
    type: 'string',
    description: 'path with } brace',
  });
  assert.equal(installParams[1].name, 'options');
  assert.equal(installParams[1].acceptsUndefined, true);
  assert.equal(installParams[1].jsonSchema.properties.enabled.type, 'boolean');
  assert.equal(installParams[1].jsonSchema.properties.requestId.type, 'string');
  assert.equal(installParams[1].jsonSchema.properties.note.description, 'template ${notReal} {x}');

  assert.deepEqual(descriptors['pluginManager/ping'].parameters, []);

  const removeParams = descriptors['pluginManager/removeBundle'].parameters;
  assert.equal(removeParams.length, 1);
  assert.equal(removeParams[0].name, 'bundleId');

  const settings = parseRemoteDescriptors(settingsSource);
  assert.equal(settings['credentials/describe'].parameters[0].acceptsUndefined, false);
  assert.equal(settings['credentials/set'].parameters.length, 2);
  assert.equal(settings['credentials/set'].parameters[1].jsonSchema.properties.value.type, 'string');
  assert.deepEqual(settings['credentials/directSchema'].parameters[0].jsonSchema, {
    type: 'object',
    properties: { token: { type: 'string' } },
  });
});

test('checkContract passes when all endpoints match DEFAULT_CONTRACT', () => {
  const result = checkContract(parseSources());
  assert.equal(result.ok, true, result.problems.join('\n'));
  assert.deepEqual(result.problems, []);
  assert.equal(result.checked.length, DEFAULT_CONTRACT.length);
  for (const item of result.checked) {
    assert.equal(item.ok, true, `${item.pkg} ${item.endpoint}`);
    assert.equal(typeof item.arity, 'number');
  }
});

test('checkContract catches missing endpoints', () => {
  const descriptors = structuredClone(parseSources());
  delete descriptors['@deepseek-ai/dsh-plugin-manager']['pluginManager/removeBundle'];

  const result = checkContract(descriptors);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('pluginManager/removeBundle')));
  const checked = result.checked.find((item) => item.endpoint === 'pluginManager/removeBundle');
  assert.equal(checked.ok, false);
  assert.equal(checked.arity, null);
});

test('checkContract catches arity mismatches', () => {
  for (const endpoint of ['pluginManager/listBundles', 'pluginManager/removeBundle']) {
    const descriptors = structuredClone(parseSources());
    const parameters = descriptors['@deepseek-ai/dsh-plugin-manager'][endpoint].parameters;
    descriptors['@deepseek-ai/dsh-plugin-manager'][endpoint].parameters = [
      ...parameters,
      { name: 'extra', acceptsUndefined: false },
    ];

    const result = checkContract(descriptors);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes(endpoint) && problem.includes('arity 2')));
    const checked = result.checked.find((item) => item.endpoint === endpoint);
    assert.equal(checked.ok, false);
    assert.equal(checked.arity, 2);
  }
});

test('checkContract catches missing required option keys', () => {
  const descriptors = structuredClone(parseSources());
  const options = descriptors['@deepseek-ai/dsh-plugin-manager']['pluginManager/installBundle'].parameters[1];
  delete options.jsonSchema.properties.requestId;

  const result = checkContract(descriptors);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('pluginManager/installBundle') && problem.includes('requestId')));
  const checked = result.checked.find((item) => item.endpoint === 'pluginManager/installBundle');
  assert.equal(checked.ok, false);
  assert.equal(checked.arity, 2);
});

test('extractTarFile extracts target files from ustar tarballs with prefixes', () => {
  const targetContent = `${pluginManagerSource}\n// ${'padding '.repeat(100)}\n`;
  const buffer = createTarGz([
    { name: 'package/', type: '5', data: '' },
    { name: 'README.md', prefix: 'package', data: 'ignore me\n' },
    {
      name: 'typert.remote-client.js',
      prefix: 'package/lib',
      data: targetContent,
      spaceTerminatedSize: true,
    },
    { name: 'package/NOTICE', data: 'notice text\n' },
  ]);

  const extracted = extractTarFile(buffer, 'lib/typert.remote-client.js');
  assert.ok(extracted, 'target file should be extracted');
  assert.equal(extracted.toString('utf8'), targetContent);

  const notice = extractTarFile(buffer, 'package/NOTICE');
  assert.ok(notice);
  assert.equal(notice.toString('utf8'), 'notice text\n');

  assert.equal(extractTarFile(buffer, 'lib/missing.js'), null);
});
