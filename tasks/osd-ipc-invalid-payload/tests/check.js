#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP_ROOT = '/app';
const QML_PATH = '/app/shell/plugins/osd/Osd.qml';

let VERIFIER_NONCE = '';
try {
  VERIFIER_NONCE = fs.readFileSync(0, 'utf8').trim();
} catch (err) {
  VERIFIER_NONCE = '';
}

class Failure extends Error {}
function fail(msg) { throw new Failure(msg); }
function requireCond(cond, msg) { if (!cond) fail(msg); }

function isIdentStart(ch) { return /[A-Za-z_$]/.test(ch); }
function isIdentPart(ch) { return /[A-Za-z0-9_$]/.test(ch); }

function skipString(src, i) {
  const quote = src[i];
  i += 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return i;
}

function skipComment(src, i) {
  if (src.startsWith('//', i)) {
    const n = src.indexOf('\n', i);
    return n === -1 ? src.length : n + 1;
  }
  if (src.startsWith('/*', i)) {
    const n = src.indexOf('*/', i + 2);
    return n === -1 ? src.length : n + 2;
  }
  return i;
}

function findMatching(src, openIdx, openChar, closeChar) {
  let depth = 0;
  let i = openIdx;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') { i = skipString(src, i); continue; }
    if (ch === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) { i = skipComment(src, i); continue; }
    if (ch === openChar) { depth += 1; i += 1; continue; }
    if (ch === closeChar) {
      depth -= 1;
      i += 1;
      if (depth === 0) return i - 1;
      continue;
    }
    i += 1;
  }
  return -1;
}

function findComponent(src, token) {
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') { i = skipString(src, i); continue; }
    if (ch === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) { i = skipComment(src, i); continue; }
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < src.length && isIdentPart(src[j])) j += 1;
      if (src.slice(i, j) === token) {
        let k = j;
        while (k < src.length && /\s/.test(src[k])) k += 1;
        if (src[k] === '{') {
          const close = findMatching(src, k, '{', '}');
          if (close < 0) fail(`unclosed ${token} component`);
          return { open: k, close };
        }
      }
      i = j;
      continue;
    }
    i += 1;
  }
  return null;
}

// Extract every function declared at component scope (ignoring nested QML
// components). This intentionally includes helper functions, not just open/show.
function extractFunctions(src, comp) {
  const funcs = [];
  let i = comp.open + 1;
  let depth = 0;
  while (i < comp.close) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') { i = skipString(src, i); continue; }
    if (ch === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) { i = skipComment(src, i); continue; }
    if (ch === '{') { depth += 1; i += 1; continue; }
    if (ch === '}') { depth -= 1; i += 1; continue; }
    if (depth === 0 && isIdentStart(ch)) {
      let j = i + 1;
      while (j < comp.close && isIdentPart(src[j])) j += 1;
      const word = src.slice(i, j);
      if (word === 'function') {
        let k = j;
        while (k < comp.close && /\s/.test(src[k])) k += 1;
        if (isIdentStart(src[k])) {
          k += 1;
          while (k < comp.close && isIdentPart(src[k])) k += 1;
        }
        while (k < comp.close && /\s/.test(src[k])) k += 1;
        if (src[k] !== '(') fail(`function declaration without parameter list near: ${JSON.stringify(src.slice(i, i + 60))}`);
        const paramsClose = findMatching(src, k, '(', ')');
        if (paramsClose < 0 || paramsClose >= comp.close) fail('unclosed function parameter list');
        let b = paramsClose + 1;
        while (b < comp.close) {
          const c = src[b];
          if (c === '"' || c === "'" || c === '`') { b = skipString(src, b); continue; }
          if (c === '/' && (src[b + 1] === '/' || src[b + 1] === '*')) { b = skipComment(src, b); continue; }
          if (c === '{') break;
          b += 1;
        }
        if (src[b] !== '{') fail('function declaration without body');
        const bodyClose = findMatching(src, b, '{', '}');
        if (bodyClose < 0 || bodyClose > comp.close) fail('unclosed function body');
        funcs.push(src.slice(i, bodyClose + 1));
        i = bodyClose + 1;
        continue;
      }
      i = j;
      continue;
    }
    i += 1;
  }
  return funcs;
}

function functionName(fn) {
  const m = /^function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(fn);
  return m ? m[1] : null;
}

function splitTopLevel(text, sep) {
  const parts = [];
  let start = 0;
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === '`') { i = skipString(text, i); continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth += 1; i += 1; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { depth -= 1; i += 1; continue; }
    if (ch === sep && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
    i += 1;
  }
  parts.push(text.slice(start));
  return parts;
}

function stripParamType(param) {
  let depth = 0;
  let i = 0;
  while (i < param.length) {
    const ch = param[i];
    if (ch === '"' || ch === "'" || ch === '`') { i = skipString(param, i); continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth += 1; i += 1; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { depth -= 1; i += 1; continue; }
    if (ch === ':' && depth === 0) {
      // Remove the QML type annotation up to a default-value '=' (if any).
      let j = i + 1;
      let d2 = 0;
      while (j < param.length) {
        const c = param[j];
        if (c === '"' || c === "'" || c === '`') { j = skipString(param, j); continue; }
        if (c === '(' || c === '[' || c === '{') { d2 += 1; j += 1; continue; }
        if (c === ')' || c === ']' || c === '}') { d2 -= 1; j += 1; continue; }
        if (c === '=' && d2 === 0) break;
        j += 1;
      }
      return (param.slice(0, i) + param.slice(j)).trim();
    }
    i += 1;
  }
  return param.trim();
}

function normalizeFunction(fn) {
  const m = /^function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(fn);
  if (!m) return fn;
  const openParen = m[0].length - 1;
  const closeParen = findMatching(fn, openParen, '(', ')');
  if (closeParen < 0) return fn;
  const params = fn.slice(openParen + 1, closeParen);
  let j = closeParen + 1;
  while (j < fn.length && fn[j] !== '{') {
    if (fn[j] === '"' || fn[j] === "'" || fn[j] === '`') { j = skipString(fn, j); continue; }
    j += 1;
  }
  if (j >= fn.length) return fn;
  const cleanedParams = splitTopLevel(params, ',').map(stripParamType).join(', ');
  return `function ${m[1]}(${cleanedParams}) ${fn.slice(j)}`;
}

function buildHarness(rootSourceFuncs, shellSourceFuncs) {
  const rootFunctions = rootSourceFuncs.map(normalizeFunction).join('\n');
  const shellFunctions = shellSourceFuncs.map(normalizeFunction).join('\n');

  const context = vm.createContext(Object.create(null), {
    name: 'osd-ipc-sandbox',
    codeGeneration: { strings: false, wasm: false }
  });

  const rootScript = `
    (function () {
      delete globalThis.console;
      var opened = false;
      var __osdShowCalls = [];
      var __osdSlice = Array.prototype.slice;
      function __osdShowStub() {
        __osdShowCalls[__osdShowCalls.length] = __osdSlice.call(arguments);
        return true;
      }
      ${rootFunctions}
      show = __osdShowStub;
      var root = {
        show: __osdShowStub,
        get opened() { return opened; },
        set opened(v) { opened = v; },
        open: typeof open === 'function' ? function () { return open.apply(null, arguments); } : undefined,
        close: typeof close === 'function' ? function () { return close.apply(null, arguments); } : undefined
      };
      globalThis.__osdHarnessRoot = {
        root: root,
        count: function () { return __osdShowCalls.length; },
        argAt: function (index) { return __osdShowCalls[index]; },
        getOpened: function () { return opened; },
        setOpened: function (value) { opened = value; }
      };
    })();
  `;
  try {
    vm.runInContext(rootScript, context, { filename: 'root-harness.js' });
  } catch (err) {
    fail(`failed to evaluate root component functions: ${err.message}`);
  }
  let rootOpenOk;
  try {
    rootOpenOk = vm.runInContext(
      'typeof globalThis.__osdHarnessRoot === "object" && typeof globalThis.__osdHarnessRoot.root.open === "function"',
      context,
      { filename: 'root-check.js' }
    );
  } catch (err) {
    fail(`failed to evaluate root component functions: ${err.message}`);
  }
  requireCond(rootOpenOk === true, 'root component has no open(payloadJson) function');

  const shellScript = `
    (function () {
      delete globalThis.console;
      var __osdRootHarness = globalThis.__osdHarnessRoot;
      delete globalThis.__osdHarnessRoot;
      var __osdParse = JSON.parse;
      var __osdStringify = JSON.stringify;
      var __osdReflectApply = Reflect.apply;
      var __osdRoot = __osdRootHarness.root;
      var __osdApi = (function (root) {
        ${shellFunctions}
        return {
          show: typeof show === 'function' ? show : undefined,
          close: typeof close === 'function' ? close : undefined,
          state: typeof state === 'function' ? state : undefined,
          ping: typeof ping === 'function' ? ping : undefined
        };
      })(__osdRoot);
      function __osdDescribe(value) {
        if (typeof value === 'string') return value;
        try { return String(value); } catch (_) { return '[unprintable]'; }
      }
      function __osdError(err) {
        if (err && (typeof err === 'object' || typeof err === 'function')) {
          try {
            var msg = err.message;
            if (msg !== undefined) return String(msg);
          } catch (_) {}
        }
        try { return String(err); } catch (_) { return '[unprintable error]'; }
      }
      function __osdInvokeMethod(name, args) {
        var fn = __osdApi[name];
        if (typeof fn !== 'function') {
          return { ok: false, missing: true, name: name };
        }
        try {
          var result = __osdReflectApply(fn, __osdApi, args);
          var isString = typeof result === 'string';
          return {
            ok: true,
            isString: isString,
            value: isString ? result : null,
            display: __osdDescribe(result)
          };
        } catch (err) {
          return { ok: false, threw: true, message: __osdError(err) };
        }
      }
      return function __osdDispatch(requestJson) {
        var req;
        try { req = __osdParse(requestJson); } catch (_) {
          return __osdStringify({ ok: false, harnessError: 'bad request' });
        }
        try {
          if (req.op === 'info') {
            return __osdStringify({
              ok: true,
              rootOpen: typeof __osdRoot.open === 'function',
              ipcShow: typeof __osdApi.show === 'function',
              ipcClose: typeof __osdApi.close === 'function',
              ipcState: typeof __osdApi.state === 'function',
              ipcPing: typeof __osdApi.ping === 'function'
            });
          }
          if (req.op === 'show') {
            return __osdStringify(__osdInvokeMethod('show', [req.payload]));
          }
          if (req.op === 'method') {
            return __osdStringify(__osdInvokeMethod(req.name, []));
          }
          if (req.op === 'setOpened') {
            __osdRootHarness.setOpened(req.value === true);
            return __osdStringify({ ok: true });
          }
          if (req.op === 'showCallsCount') {
            return __osdStringify({ ok: true, count: __osdRootHarness.count() });
          }
          if (req.op === 'showCallArgs') {
            var callArgs = __osdRootHarness.argAt(req.index);
            var argsJson = null;
            if (callArgs !== undefined && callArgs !== null) {
              try {
                var text = __osdStringify(callArgs);
                if (typeof text === 'string') argsJson = text;
              } catch (_) {
                argsJson = null;
              }
            }
            return __osdStringify({ ok: true, argsJson: argsJson });
          }
          return __osdStringify({ ok: false, harnessError: 'unknown request' });
        } catch (err) {
          return __osdStringify({ ok: false, harnessError: __osdError(err) });
        }
      };
    })()
  `;
  let driver;
  try {
    driver = vm.runInContext(shellScript, context, { filename: 'shell-harness.js' });
  } catch (err) {
    fail(`failed to evaluate ShellIpc functions: ${err.message}`);
  }
  requireCond(typeof driver === 'function', 'failed to evaluate ShellIpc functions');

  function invoke(request) {
    let raw;
    try {
      raw = driver(JSON.stringify(request));
    } catch (err) {
      fail(`sandbox execution error: ${err && err.message ? err.message : String(err)}`);
    }
    requireCond(typeof raw === 'string', 'sandbox driver returned a non-string result');
    let response;
    try {
      response = JSON.parse(raw);
    } catch (err) {
      fail('sandbox driver returned invalid JSON');
    }
    requireCond(response !== null && typeof response === 'object' && !Array.isArray(response),
      'sandbox driver returned a malformed response');
    if (typeof response.harnessError === 'string') {
      fail(`sandbox harness error: ${response.harnessError}`);
    }
    return response;
  }

  const info = invoke({ op: 'info' });
  requireCond(info.ok === true && info.rootOpen === true, 'root component has no open(payloadJson) function');
  for (const [name, key] of [['show', 'ipcShow'], ['close', 'ipcClose'], ['state', 'ipcState'], ['ping', 'ipcPing']]) {
    requireCond(info.ok === true && info[key] === true, `ShellIpc is missing function ${name}`);
  }

  function showCallsCount() {
    const response = invoke({ op: 'showCallsCount' });
    requireCond(response.ok === true && typeof response.count === 'number' && Number.isInteger(response.count) && response.count >= 0,
      'sandbox driver returned invalid showCalls count');
    return response.count;
  }

  function showCallArgs(index) {
    const response = invoke({ op: 'showCallArgs', index });
    requireCond(response.ok === true && (response.argsJson === null || typeof response.argsJson === 'string'),
      'sandbox driver returned invalid show call arguments');
    if (response.argsJson === null) return null;
    try {
      return JSON.parse(response.argsJson);
    } catch (err) {
      fail('sandbox driver returned invalid show call argument JSON');
    }
  }

  function setOpened(value) {
    const response = invoke({ op: 'setOpened', value: value === true });
    requireCond(response.ok === true, 'sandbox driver failed to set open state');
  }

  return { invoke, showCallsCount, showCallArgs, setOpened };
}

function assertSafeRegularFile(filePath, rootDir) {
  const rel = path.relative(rootDir, filePath);
  requireCond(rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel), 'invalid candidate artifact path');
  const components = [rootDir].concat(rel.split(path.sep));
  let current = '';
  for (let i = 0; i < components.length; i += 1) {
    const comp = components[i];
    requireCond(comp !== '' && comp !== '.' && comp !== '..', 'invalid candidate artifact path');
    current = i === 0 ? comp : path.join(current, comp);
    let st;
    try {
      st = fs.lstatSync(current);
    } catch (err) {
      fail(`candidate artifact path missing or unreadable: ${current}`);
    }
    if (st.isSymbolicLink()) fail(`symlinked candidate artifact path rejected: ${current}`);
    if (i < components.length - 1) {
      if (!st.isDirectory()) fail(`candidate artifact path component is not a directory: ${current}`);
    } else if (!st.isFile()) {
      fail(`candidate artifact is not a regular file: ${current}`);
    }
  }
  return current;
}

function readCandidateSource(filePath) {
  const safePath = assertSafeRegularFile(filePath, APP_ROOT);
  let fd;
  try {
    fd = fs.openSync(safePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const st = fs.fstatSync(fd);
    requireCond(st.isFile(), 'candidate artifact is not a regular file');
    return fs.readFileSync(fd, 'utf8');
  } catch (err) {
    if (err instanceof Failure) throw err;
    fail(`failed to read candidate artifact safely: ${err.message}`);
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (err) {}
    }
  }
}

function main() {
  requireCond(/^[0-9a-f]{16,}$/.test(VERIFIER_NONCE), 'verifier nonce missing or invalid');
  const src = readCandidateSource(QML_PATH);
  const rootComp = findComponent(src, 'Item');
  requireCond(rootComp, 'could not locate root Item component in Osd.qml');
  const shellComp = findComponent(src, 'ShellIpc');
  requireCond(shellComp, 'could not locate ShellIpc component in Osd.qml');
  const rootFuncs = extractFunctions(src, rootComp);
  const shellFuncs = extractFunctions(src, shellComp);
  const rootNames = rootFuncs.map(functionName);
  const shellNames = shellFuncs.map(functionName);
  requireCond(rootNames.includes('open'), 'root component has no open(payloadJson) function');
  requireCond(rootNames.includes('close'), 'root component has no close() function');
  for (const name of ['show', 'close', 'state', 'ping']) {
    requireCond(shellNames.includes(name), `ShellIpc missing ${name} function`);
  }

  function freshHarness() { return buildHarness(rootFuncs, shellFuncs); }
  function callShow(h, payload) {
    const response = h.invoke({ op: 'show', payload });
    if (response.threw === true) {
      const message = typeof response.message === 'string' ? response.message : '';
      fail(`ipc.show(${JSON.stringify(payload)}) threw uncaught: ${message}`);
    }
    requireCond(response.ok === true, `ipc.show(${JSON.stringify(payload)}) could not be called`);
    const display = typeof response.display === 'string' ? response.display : '';
    requireCond(
      response.isString === true && typeof response.value === 'string' && response.value.length > 0,
      `ipc.show(${JSON.stringify(payload)}) returned invalid value ${display}`
    );
    return response.value;
  }
  function callMethod(h, name) {
    const response = h.invoke({ op: 'method', name });
    if (response.threw === true) {
      const message = typeof response.message === 'string' ? response.message : '';
      fail(`ipc.${name}() threw uncaught: ${message}`);
    }
    requireCond(response.ok === true, `ipc.${name}() could not be called`);
    return response.isString === true && typeof response.value === 'string' ? response.value : null;
  }

  // Malformed/non-usable payloads must return a non-success string, not throw,
  // not invoke show(), and not change OSD state.
  const malformed = [
    '--help', '-h', 'not-json', '{', '{"message":', '{"icon":',
    '{"message":}', '{"message":"hi"} trailing', 'null',
    '[]', '"text"', '42', 'true'
  ];
  for (const payload of malformed) {
    const h = freshHarness();
    const before = h.showCallsCount();
    const result = callShow(h, payload);
    requireCond(result !== 'ok', `malformed payload ${JSON.stringify(payload)} returned "ok"`);
    requireCond(h.showCallsCount() === before, `malformed payload ${JSON.stringify(payload)} called OSD show()`);
    requireCond(callMethod(h, 'state') === 'closed', `malformed payload ${JSON.stringify(payload)} opened the OSD`);
  }

  // A malformed payload while already open must report an error without mutating state.
  {
    const h = freshHarness();
    h.setOpened(true);
    const before = h.showCallsCount();
    const result = callShow(h, '--help');
    requireCond(result !== 'ok', 'malformed payload returned ok while OSD open');
    requireCond(h.showCallsCount() === before, 'malformed payload invoked show while OSD open');
    requireCond(callMethod(h, 'state') === 'open', 'malformed payload changed open OSD state');
  }

  // Valid payloads preserve exact field mapping and defaults, including empty/{}.
  const validCases = [
    { payload: '', expected: ['', '', '', '100', '', '1200'] },
    { payload: '{}', expected: ['', '', '', '100', '', '1200'] },
    { payload: '{"message":"hi"}', expected: ['', 'hi', '', '100', '', '1200'] },
    {
      payload: '{"icon":"x","message":"hi","value":40,"max":100,"progressText":"40%","duration":1200}',
      expected: ['x', 'hi', '40', '100', '40%', '1200']
    },
    { payload: '{"value":0,"max":0}', expected: ['', '', '0', '0', '', '1200'] },
  ];
  for (const { payload, expected } of validCases) {
    const h = freshHarness();
    const result = callShow(h, payload);
    requireCond(result === 'ok', `valid payload ${JSON.stringify(payload)} returned ${JSON.stringify(result)}`);
    const showCount = h.showCallsCount();
    requireCond(showCount === 1, `valid payload ${JSON.stringify(payload)} called show ${showCount} times`);
    const args = h.showCallArgs(0);
    requireCond(Array.isArray(args) && args.length >= 6, `show() called with too few args for ${JSON.stringify(payload)}`);
    const got = args.slice(0, 6);
    requireCond(JSON.stringify(got) === JSON.stringify(expected),
      `show() args mismatch for ${JSON.stringify(payload)}: got ${JSON.stringify(got)} expected ${JSON.stringify(expected)}`);
  }

  // Healthy close/state/ping behavior remains intact.
  {
    const h = freshHarness();
    requireCond(callMethod(h, 'ping') === 'ok', 'ping() did not return ok');
    requireCond(callMethod(h, 'state') === 'closed', 'initial state() should be closed');
    h.setOpened(true);
    requireCond(callMethod(h, 'state') === 'open', 'state() should reflect open');
    requireCond(callMethod(h, 'close') === 'ok', 'close() did not return ok');
    requireCond(callMethod(h, 'state') === 'closed', 'close() did not close the OSD');
  }

  console.error('osd-ipc-invalid-payload: all checks passed');
  console.log(`VERIFIER_PASS:${VERIFIER_NONCE}`);
}

try {
  main();
} catch (err) {
  console.error(`FAIL: ${err instanceof Failure ? err.message : err.stack}`);
  process.exit(1);
}
