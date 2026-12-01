// Runs apps-script/Signal.gs (room signaling) in Node with a fake script cache, for the browser tests.
// The same file is in every typing game repo.   const sig = require('./sigmock'); sig(bodyText) -> JSON text
const fs = require('fs'), vm = require('vm'), path = require('path');
const cache = {};
const ctx = {
  CacheService: { getScriptCache: () => ({ get: k => (k in cache ? cache[k] : null), put: (k, v) => { cache[k] = String(v); }, remove: k => { delete cache[k]; }, removeAll: ks => ks.forEach(k => delete cache[k]) }) },
  LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }) },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: s => ({ content: s, setMimeType() { return this; } }) },
  JSON, Math, Number, String, Array, Object,
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Signal.gs'), 'utf8'), ctx);
module.exports = (body) => ctx.doPost({ postData: { contents: body } }).content;
module.exports.cache = cache;
