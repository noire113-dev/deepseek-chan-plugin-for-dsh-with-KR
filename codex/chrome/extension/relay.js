'use strict';

// A live port represents one generating document. No URL, input or tab ID is stored.
const active = new Map();
const running = new Set(['thinking', 'working']);
const terminal = new Set(['idle', 'done', 'error']);
let host = null, tick = null, closeTimer = null;
function badge(ok, reason = '') {
  chrome.action.setBadgeText({text:ok ? '' : '!'});
  const retry = 'Windows는 install.cmd, Mac은 웹_연동_등록.command를 실행한 뒤 아이콘을 클릭해 주세요.';
  chrome.action.setTitle({title:ok ? '딥시크짱 · 상태 파일 기록 성공 · 클릭해서 인사하기' :
    (reason || '연결 프로그램을 시작할 수 없어요.') + ' ' + retry});
}
function emit(state) {
  clearTimeout(closeTimer);
  if (!host) {
    let opened;
    try { opened = chrome.runtime.connectNative('kr.deepseekchan.codex'); }
    catch { badge(false); return; }
    host = opened;
    opened.onMessage.addListener(reply => { if (host === opened) badge(reply?.ok === true, '상태 파일을 쓸 수 없어요. 사용자 폴더의 권한을 확인해 주세요.'); });
    opened.onDisconnect.addListener(() => {
      const failed = !!chrome.runtime.lastError;
      if (host === opened) {
        host = null;
        if (failed || active.size) badge(false);
      }
    });
  }
  try { host.postMessage({state}); }
  catch { host = null; badge(false); }
  if (!active.size) {
    closeTimer = setTimeout(() => {
      const old = host;
      host = null;
      old?.disconnect();
    }, 2200);
  }
}
// A local connection test never submits a prompt or overwrites an active response.
function greet() {
  if (active.size) pulse();
  else emit('hello');
}
chrome.runtime.onInstalled.addListener(greet);
chrome.action.onClicked.addListener(greet);
function pulse() {
  if (active.size) emit([...active.values()].includes('working') ? 'working' : 'thinking');
}
function finish(port, state) {
  if (!active.delete(port)) return;
  if (active.size) { pulse(); return; }
  clearInterval(tick);
  tick = null;
  emit(state);
}
chrome.runtime.onConnect.addListener(port => {
  const sender = port.sender;
  if (port.name !== 'chatgpt-state-v1' || sender?.id !== chrome.runtime.id ||
      sender?.frameId !== 0 || !sender?.url?.startsWith('https://chatgpt.com/')) {
    port.disconnect();
    return;
  }
  port.onDisconnect.addListener(() => { void chrome.runtime.lastError; finish(port, 'idle'); });
  port.onMessage.addListener(msg => {
    if (!msg || typeof msg !== 'object' || Object.keys(msg).length !== 1) return;
    if (running.has(msg.state)) {
      if (active.get(port) === msg.state) return;
      active.set(port, msg.state);
      pulse();
      if (!tick) tick = setInterval(pulse, 4000);
    } else if (terminal.has(msg.state)) {
      finish(port, msg.state);
      port.disconnect();
    }
  });
});
