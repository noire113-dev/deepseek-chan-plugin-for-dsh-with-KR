import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OPEN_TO_CLOSE = { '{': '}', '[': ']', '(': ')' };

export const DEFAULT_CONTRACT = [
  {
    pkg: '@deepseek-ai/dsh-plugin-manager',
    endpoint: 'pluginManager/listBundles',
    allowedArities: [0, 1],
  },
  {
    pkg: '@deepseek-ai/dsh-plugin-manager',
    endpoint: 'pluginManager/installBundle',
    allowedArities: [2],
    optionParamIndex: 1,
    requiredOptionKeys: ['enabled', 'requestId'],
  },
  {
    pkg: '@deepseek-ai/dsh-plugin-manager',
    endpoint: 'pluginManager/removeBundle',
    allowedArities: [1],
  },
  {
    pkg: '@deepseek-ai/dsh-plugin-manager',
    endpoint: 'pluginManager/waitForInstall',
    allowedArities: [1],
  },
  {
    pkg: '@deepseek-ai/dsh-api-settings-controller',
    endpoint: 'credentials/describe',
    allowedArities: [1],
  },
  {
    pkg: '@deepseek-ai/dsh-api-settings-controller',
    endpoint: 'credentials/set',
    allowedArities: [2],
  },
];

function isWhitespace(ch) {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\v' || ch === '\f';
}

function isIdentStart(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}

function skipLineComment(text, i) {
  i += 2;
  while (i < text.length && text[i] !== '\n') i++;
  return i;
}

function skipBlockComment(text, i) {
  const end = text.indexOf('*/', i + 2);
  return end === -1 ? text.length : end + 2;
}

function skipWsComments(text, i) {
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (isWhitespace(ch)) {
      i++;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      i = skipLineComment(text, i);
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i = skipBlockComment(text, i);
      continue;
    }
    break;
  }
  return i;
}

function skipTemplateExpression(text, openBrace) {
  let i = openBrace + 1;
  let depth = 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '/') {
      i = skipLineComment(text, i);
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i = skipBlockComment(text, i);
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipString(text, i);
      continue;
    }
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return i;
}

function skipString(text, i) {
  const quote = text[i];
  i++;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (quote === '`' && ch === '$' && text[i + 1] === '{') {
      i = skipTemplateExpression(text, i + 1);
      continue;
    }
    if (ch === quote) return i + 1;
    i++;
  }
  return i;
}

function findMatching(text, openIndex, open, close) {
  let depth = 0;
  let i = openIndex;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '/') {
      i = skipLineComment(text, i);
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i = skipBlockComment(text, i);
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipString(text, i);
      continue;
    }
    if (ch === open) {
      depth++;
    } else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

function readStringLiteral(text, i) {
  const quote = text[i];
  let value = '';
  i++;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      const next = text[i + 1];
      i += 2;
      if (next === undefined) break;
      switch (next) {
        case 'n':
          value += '\n';
          break;
        case 'r':
          value += '\r';
          break;
        case 't':
          value += '\t';
          break;
        case 'b':
          value += '\b';
          break;
        case 'f':
          value += '\f';
          break;
        case 'v':
          value += '\v';
          break;
        case '0':
          value += '\0';
          break;
        case 'x': {
          const hex = text.slice(i, i + 2);
          if (/^[0-9a-fA-F]{2}$/.test(hex)) {
            value += String.fromCharCode(parseInt(hex, 16));
            i += 2;
          } else {
            value += 'x';
          }
          break;
        }
        case 'u': {
          if (text[i] === '{') {
            const end = text.indexOf('}', i + 1);
            if (end !== -1) {
              const hex = text.slice(i + 1, end);
              if (/^[0-9a-fA-F]+$/.test(hex)) {
                value += String.fromCodePoint(parseInt(hex, 16));
                i = end + 1;
              } else {
                value += 'u';
              }
            } else {
              value += 'u';
            }
          } else {
            const hex = text.slice(i, i + 4);
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
              value += String.fromCharCode(parseInt(hex, 16));
              i += 4;
            } else {
              value += 'u';
            }
          }
          break;
        }
        case '\r':
          if (text[i] === '\n') i++;
          break;
        case '\n':
          break;
        default:
          value += next;
          break;
      }
      continue;
    }
    if (ch === quote) return { value, end: i + 1 };
    if (quote === '`' && ch === '$' && text[i + 1] === '{') {
      i = skipTemplateExpression(text, i + 1);
      continue;
    }
    value += ch;
    i++;
  }
  return { value, end: i };
}

function readKey(text, i, end) {
  if (i >= end) return null;
  const ch = text[i];
  if (ch === '"' || ch === "'" || ch === '`') {
    const literal = readStringLiteral(text, i);
    return { key: literal.value, end: literal.end };
  }
  if (isIdentStart(ch)) {
    let j = i + 1;
    while (j < end && isIdentPart(text[j])) j++;
    return { key: text.slice(i, j), end: j };
  }
  return null;
}

function skipValueEnd(text, i, end) {
  i = skipWsComments(text, i);
  if (i >= end) return end;
  const ch = text[i];
  if (ch === '"' || ch === "'" || ch === '`') return skipString(text, i);
  if (OPEN_TO_CLOSE[ch]) {
    const close = findMatching(text, i, ch, OPEN_TO_CLOSE[ch]);
    return close === -1 ? end : close + 1;
  }
  while (i < end) {
    const c = text[i];
    if (c === ',' || c === '}' || c === ']' || c === ')') return i;
    if (c === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      i = skipWsComments(text, i);
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      i = skipString(text, i);
      continue;
    }
    i++;
  }
  return i;
}

function findTopLevelValue(text, open, close, target) {
  let i = open + 1;
  while (i < close) {
    i = skipWsComments(text, i);
    if (i >= close) break;
    if (text[i] === ',') {
      i++;
      continue;
    }
    if (text[i] === '.' && text[i + 1] === '.' && text[i + 2] === '.') {
      const next = skipValueEnd(text, i + 3, close);
      i = next > i ? next : i + 1;
      continue;
    }
    const keyInfo = readKey(text, i, close);
    if (!keyInfo) {
      const next = skipValueEnd(text, i, close);
      i = next > i ? next : i + 1;
      continue;
    }
    const colonIndex = skipWsComments(text, keyInfo.end);
    if (text[colonIndex] !== ':') {
      i = keyInfo.end;
      continue;
    }
    const valueStart = skipWsComments(text, colonIndex + 1);
    if (keyInfo.key === target) return valueStart;
    const next = skipValueEnd(text, valueStart, close);
    i = next > i ? next : i + 1;
  }
  return -1;
}

function findRemoteInfoObject(text) {
  const name = 'createTypertRemoteInfo';
  let i = 0;
  while (i < text.length) {
    i = skipWsComments(text, i);
    if (i >= text.length) break;
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipString(text, i);
      continue;
    }
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < text.length && isIdentPart(text[j])) j++;
      if (text.slice(i, j) === name) {
        let k = skipWsComments(text, j);
        if (text[k] === '(') {
          k = skipWsComments(text, k + 1);
          if (text[k] === '{') {
            const close = findMatching(text, k, '{', '}');
            if (close === -1) return null;
            return { open: k, close };
          }
        }
      }
      i = j;
      continue;
    }
    i++;
  }
  return null;
}

function findMethodsBlock(text, objOpen, objClose) {
  let i = objOpen + 1;
  let depth = 1;
  while (i < objClose) {
    i = skipWsComments(text, i);
    if (i >= objClose) break;
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipString(text, i);
      continue;
    }
    if (ch === '{' || ch === '[' || ch === '(') {
      depth++;
      i++;
      continue;
    }
    if (ch === '}' || ch === ']' || ch === ')') {
      depth--;
      i++;
      continue;
    }
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < objClose && isIdentPart(text[j])) j++;
      const word = text.slice(i, j);
      if (depth === 1 && word === 'methods') {
        let k = skipWsComments(text, j);
        if (text[k] === ':') {
          k = skipWsComments(text, k + 1);
          if (text[k] === '{') {
            const close = findMatching(text, k, '{', '}');
            if (close === -1) return null;
            return { open: k, close };
          }
        }
      }
      i = j;
      continue;
    }
    i++;
  }
  return null;
}

function findSchemaStart(text, open, close) {
  const direct = findTopLevelValue(text, open, close, 'jsonSchema');
  if (direct !== -1) return direct;
  const codecStart = findTopLevelValue(text, open, close, 'codec');
  if (codecStart !== -1 && text[codecStart] === '{') {
    const codecEnd = findMatching(text, codecStart, '{', '}');
    if (codecEnd !== -1) {
      const nested = findTopLevelValue(text, codecStart, codecEnd, 'jsonSchema');
      if (nested !== -1) return nested;
    }
  }
  return -1;
}

function parseParameterObject(text, open, close) {
  const parameter = { name: '', acceptsUndefined: false };

  const nameStart = findTopLevelValue(text, open, close, 'name');
  if (nameStart !== -1 && (text[nameStart] === '"' || text[nameStart] === "'" || text[nameStart] === '`')) {
    parameter.name = readStringLiteral(text, nameStart).value;
  }

  const acceptsStart = findTopLevelValue(text, open, close, 'acceptsUndefined');
  if (acceptsStart !== -1) {
    parameter.acceptsUndefined = /^true(?![A-Za-z0-9_$])/.test(text.slice(acceptsStart, acceptsStart + 5));
  }

  const schemaStart = findSchemaStart(text, open, close);
  if (schemaStart !== -1 && text[schemaStart] === '{') {
    const schemaEnd = findMatching(text, schemaStart, '{', '}');
    if (schemaEnd !== -1) {
      const raw = text.slice(schemaStart, schemaEnd + 1);
      try {
        parameter.jsonSchema = JSON.parse(raw);
      } catch (err) {
        throw new Error(`Invalid jsonSchema for parameter "${parameter.name}": ${err.message}`);
      }
    }
  }

  return parameter;
}

function parseParametersArray(text, open, close) {
  const parameters = [];
  let i = open + 1;
  while (i < close) {
    i = skipWsComments(text, i);
    if (i >= close) break;
    if (text[i] === ',') {
      i++;
      continue;
    }
    if (text[i] === '{') {
      const end = findMatching(text, i, '{', '}');
      if (end === -1) break;
      parameters.push(parseParameterObject(text, i, end));
      i = end + 1;
      continue;
    }
    const next = skipValueEnd(text, i, close);
    i = next > i ? next : i + 1;
  }
  return parameters;
}

export function parseRemoteDescriptors(sourceText) {
  if (typeof sourceText !== 'string') {
    throw new TypeError('sourceText must be a string');
  }
  const callObject = findRemoteInfoObject(sourceText);
  if (!callObject) {
    throw new Error('createTypertRemoteInfo(...) call not found');
  }
  const methods = findMethodsBlock(sourceText, callObject.open, callObject.close);
  if (!methods) {
    throw new Error('methods block not found in createTypertRemoteInfo(...)');
  }

  const descriptors = {};
  let i = methods.open + 1;
  while (i < methods.close) {
    i = skipWsComments(sourceText, i);
    if (i >= methods.close) break;
    if (sourceText[i] === ',') {
      i++;
      continue;
    }
    const keyInfo = readKey(sourceText, i, methods.close);
    if (!keyInfo) {
      const next = skipValueEnd(sourceText, i, methods.close);
      i = next > i ? next : i + 1;
      continue;
    }
    const colonIndex = skipWsComments(sourceText, keyInfo.end);
    if (sourceText[colonIndex] !== ':') {
      i = keyInfo.end;
      continue;
    }
    const valueStart = skipWsComments(sourceText, colonIndex + 1);
    if (sourceText[valueStart] !== '{') {
      const next = skipValueEnd(sourceText, valueStart, methods.close);
      i = next > valueStart ? next : valueStart + 1;
      continue;
    }
    const valueEnd = findMatching(sourceText, valueStart, '{', '}');
    if (valueEnd === -1) break;

    const paramsStart = findTopLevelValue(sourceText, valueStart, valueEnd, 'parameters');
    let parameters = [];
    if (paramsStart !== -1 && sourceText[paramsStart] === '[') {
      const paramsEnd = findMatching(sourceText, paramsStart, '[', ']');
      if (paramsEnd !== -1) {
        parameters = parseParametersArray(sourceText, paramsStart, paramsEnd);
      }
    }
    descriptors[keyInfo.key] = { parameters };
    i = valueEnd + 1;
  }
  return descriptors;
}

export function checkContract(descriptorsByPkg, contract = DEFAULT_CONTRACT) {
  const problems = [];
  const checked = [];

  for (const entry of contract) {
    const pkgDescriptors = descriptorsByPkg?.[entry.pkg];
    const descriptor = pkgDescriptors?.[entry.endpoint];
    if (!descriptor) {
      problems.push(`${entry.pkg} ${entry.endpoint}: endpoint missing from remote client descriptors`);
      checked.push({ pkg: entry.pkg, endpoint: entry.endpoint, arity: null, ok: false });
      continue;
    }

    const arity = descriptor.parameters.length;
    let ok = true;

    if (!entry.allowedArities.includes(arity)) {
      ok = false;
      problems.push(
        `${entry.pkg} ${entry.endpoint}: arity ${arity} is not allowed (expected ${entry.allowedArities.join(' or ')})`
      );
    }

    if (entry.requiredOptionKeys?.length) {
      const optionParam = descriptor.parameters[entry.optionParamIndex];
      const properties = optionParam?.jsonSchema?.properties;
      for (const key of entry.requiredOptionKeys) {
        if (!properties || !Object.prototype.hasOwnProperty.call(properties, key)) {
          ok = false;
          problems.push(
            `${entry.pkg} ${entry.endpoint}: option parameter ${entry.optionParamIndex} is missing required key "${key}"`
          );
        }
      }
    }

    checked.push({ pkg: entry.pkg, endpoint: entry.endpoint, arity, ok });
  }

  return { ok: problems.length === 0, problems, checked };
}

function readCString(buffer, start, length) {
  const slice = buffer.subarray(start, start + length);
  const nul = slice.indexOf(0);
  const end = nul === -1 ? slice.length : nul;
  return slice.subarray(0, end).toString('utf8');
}

function isZeroBlock(block) {
  for (let i = 0; i < block.length; i++) {
    if (block[i] !== 0) return false;
  }
  return true;
}

export function extractTarFile(tgzBuffer, targetSuffix) {
  const tar = gunzipSync(tgzBuffer);
  const suffix = String(targetSuffix).replace(/^\.?\//, '');
  let offset = 0;
  let pendingLongName = null;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (isZeroBlock(header)) break;

    const nameField = readCString(header, 0, 100);
    const sizeField = readCString(header, 124, 12).trim();
    const size = sizeField.length > 0 ? parseInt(sizeField, 8) : 0;
    if (Number.isNaN(size) || size < 0) {
      throw new Error('Invalid tar entry size');
    }
    const typeByte = header[156] || 0x30;
    const typeFlag = String.fromCharCode(typeByte);
    const prefix = readCString(header, 345, 155);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) {
      throw new Error('Truncated tar archive');
    }

    let fullName = prefix ? `${prefix}/${nameField}` : nameField;
    if (pendingLongName !== null) {
      fullName = pendingLongName;
      pendingLongName = null;
    }

    if (typeFlag === 'L') {
      pendingLongName = tar.subarray(dataStart, dataEnd).toString('utf8').replace(/\0+$/, '');
    } else if (typeFlag === '0' || typeFlag === '\0') {
      const normalized = fullName.replace(/^\.\//, '').replace(/\\/g, '/');
      if (normalized === suffix || normalized.endsWith(`/${suffix}`)) {
        return Buffer.from(tar.subarray(dataStart, dataEnd));
      }
    }

    offset = dataStart + Math.ceil(size / 512) * 512;
  }

  return null;
}

function parseArgs(argv) {
  let tag = 'next';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--tag') {
      tag = argv[++i] ?? 'next';
    } else if (arg.startsWith('--tag=')) {
      tag = arg.slice('--tag='.length);
    }
  }
  return { tag };
}

async function main() {
  const { tag } = parseArgs(process.argv.slice(2));
  const packages = [...new Set(DEFAULT_CONTRACT.map((entry) => entry.pkg))];
  const descriptorsByPkg = {};

  try {
    for (const pkg of packages) {
      const metadataUrl = `https://registry.npmjs.org/${pkg}/${encodeURIComponent(tag)}`;
      const metadataResponse = await fetch(metadataUrl, { headers: { accept: 'application/json' } });
      if (!metadataResponse.ok) {
        throw new Error(`Failed to fetch ${metadataUrl}: HTTP ${metadataResponse.status}`);
      }
      const metadata = await metadataResponse.json();
      const tarballUrl = metadata?.dist?.tarball;
      if (!tarballUrl) {
        throw new Error(`No dist.tarball in metadata for ${pkg}@${tag}`);
      }
      const tarballResponse = await fetch(tarballUrl);
      if (!tarballResponse.ok) {
        throw new Error(`Failed to download ${tarballUrl}: HTTP ${tarballResponse.status}`);
      }
      const tarball = Buffer.from(await tarballResponse.arrayBuffer());
      const remoteSource = extractTarFile(tarball, 'lib/typert.remote-client.js');
      if (!remoteSource) {
        throw new Error(`${pkg}@${tag} tarball did not contain lib/typert.remote-client.js`);
      }
      descriptorsByPkg[pkg] = parseRemoteDescriptors(remoteSource.toString('utf8'));
    }

    const result = checkContract(descriptorsByPkg);
    for (const item of result.checked) {
      const status = item.ok ? 'OK  ' : 'FAIL';
      const arity = item.arity === null ? 'missing' : `arity ${item.arity}`;
      console.log(`${status} ${item.pkg} ${item.endpoint} (${arity})`);
    }

    if (!result.ok) {
      for (const problem of result.problems) {
        console.error(`PROBLEM: ${problem}`);
      }
      process.exitCode = 1;
      return;
    }
    console.log(`DSH remote contract OK for dist-tag "${tag}" (${result.checked.length} endpoints).`);
  } catch (err) {
    console.error(`DSH contract check failed: ${err.message}`);
    process.exitCode = 1;
  }
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && (process.argv[1] === currentFile || path.resolve(process.argv[1]) === currentFile)) {
  await main();
}
