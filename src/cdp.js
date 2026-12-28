'use strict';
const config = require('./config');
const path = require('node:path');
const {fileURLToPath} = require('node:url');
const fs = require('node:fs');
function selectPage(targets, expectedPath, port) {
  const normalize = file => process.platform==='win32' ? file.toLowerCase() : file;
  const matches = targets.filter(t => {
    if (t.type !== 'page' || !t.url?.startsWith('file:')) return false;
    try {
      const socket = new URL(t.webSocketDebuggerUrl);
      return socket.protocol==='ws:' && socket.hostname==='127.0.0.1' && Number(socket.port)===port &&
        normalize(fileURLToPath(t.url))===normalize(expectedPath);
    } catch { return false; }
  });
  if (matches.length !== 1) throw Error('需要一个与 QUEENS_CASINO_APP 匹配的游戏页面。');
  return matches[0];
}
class CDP {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    socket.addEventListener('message', event => {
      const message = JSON.parse(String(event.data));
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result);
    });
    socket.addEventListener('close', () => {
      for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('Game debugger disconnected')); }
      this.pending.clear();
    });
  }
  static async connect(port = Number(process.env.QUEENS_CASINO_PORT || 9224)) {
    if (!Number.isInteger(port) || port<1024 || port>65535) throw Error('端口无效。');
    const expected = path.join(config.app,'out','renderer','index.html');
    if (config.sha256(fs.readFileSync(path.join(config.assets,config.bundle)))!==config.bundleHash) {
      throw Error('实机接口只适配未经修改的一代 1.4.0 脚本。');
    }
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(4000) });
    const targets = await response.json();
    const target = selectPage(targets,expected,port);
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { socket.close(); reject(new Error('Debugger connection timed out')); }, 5000);
      socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Debugger connection failed')); }, { once: true });
    });
    return new CDP(socket);
  }
  command(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Debugger command timed out: ' + method)); }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  close() { this.socket.close(); }
}
module.exports = { CDP, selectPage };
