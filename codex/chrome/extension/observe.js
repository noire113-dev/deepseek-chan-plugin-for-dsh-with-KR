(() => {
  'use strict';

  // Presence of controls is sufficient, even when a tab is in the background.
  const inView = el => !!el?.isConnected && el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility !== 'hidden';
  const firstVisible = (scope, selector) => {
    for (const node of scope.querySelectorAll(selector)) if (inView(node)) return node;
    return null;
  };

  // Only inspect UI controls and structural turn markers. Never inspect message text or the draft.
  const composerQuery = '#prompt-textarea, [data-testid="composer-text-input"]';
  const stopQuery = [
    'button[data-testid="stop-button"]', 'button[data-testid="stop-generating-button"]',
    'button[data-testid="composer-stop-button"]', 'button[aria-label="Stop generating" i]',
    'button[aria-label="Stop streaming" i]', 'button[aria-label="Stop response" i]',
    'button[aria-label="응답 중지"]', 'button[aria-label="생성 중지"]',
    'button[aria-label="답변 생성 중지"]', 'button[aria-label="응답 생성 중지"]',
    'button#composer-submit-button[aria-label="중지"]', 'button#composer-submit-button[aria-label="Stop" i]',
  ].join(',');
  const sendQuery = [
    'button[data-testid="send-button"]', 'button[data-testid="composer-send-button"]',
    'button[aria-label="Send prompt" i]', 'button[aria-label="Send message" i]',
    'button[aria-label="프롬프트 보내기"]', 'button[aria-label="메시지 보내기"]',
    'button#composer-submit-button[aria-label="보내기"]',
  ].join(',');
  const streamingQuery = '[data-is-streaming="true"], .result-streaming, [data-testid="streaming-indicator"]';
  const errorQuery = '[data-testid="conversation-turn-error"], [data-testid="network-error"], ' +
    '[data-testid="message-error"], [data-testid="response-error"], [data-testid="error-message"]';
  const assistantQuery = '[data-message-author-role="assistant"], article[data-turn="assistant"]';
  function latestAssistant() {
    const nodes = (document.querySelector('main') || document).querySelectorAll(assistantQuery);
    return nodes[nodes.length - 1] || null;
  }
  let port = null, current = null, scheduled = null, ticker = null;
  let previous = latestAssistant(), oldError = firstVisible(document, errorQuery);
  let path = location.pathname;

  function report(state) {
    if (!chrome.runtime?.id) { cleanup(); return; }
    const terminal = state === 'idle' || state === 'done' || state === 'error';
    if (!port && terminal) return;
    if (!port) {
      const link = chrome.runtime.connect({name:'chatgpt-state-v1'});
      link.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (port === link) port = null;
      });
      port = link;
    }
    try { port.postMessage({state}); } catch { port = null; }
    if (terminal) port = null; // The worker closes its end after consuming the last state.
  }
  function finish(state) {
    current = null;
    report(state);
  }
  function start(confirmed, baseline) {
    if (current) return;
    current = {start:Date.now(), baseline, confirmed, stopped:false, progress:false, quiet:0};
    report('thinking');
  }
  function schedule(delay = 150) {
    if (scheduled === null) scheduled = setTimeout(scan, delay);
  }
  function scan() {
    if (scheduled !== null) clearTimeout(scheduled);
    scheduled = null;
    if (!chrome.runtime?.id) { cleanup(); return; }
    const now = Date.now();
    const active = firstVisible(document, stopQuery) || firstVisible(document, streamingQuery);
    const latest = latestAssistant();
    const fault = firstVisible(document, errorQuery);
    if (path !== location.pathname) {
      // Sending the first message changes / to /c/... without replacing the document.
      const assigned = !/\/c\/[^/]+/.test(path) && /\/c\/[^/]+/.test(location.pathname);
      path = location.pathname;
      if (!assigned && current) finish('idle');
      if (!current) { previous = latest; oldError = fault; }
    }
    if (active && !current) start(true, previous);
    if (current) {
      const g = current;
      if (latest && latest !== g.baseline) g.progress = true;
      const elapsed = now - g.start;
      if (fault && fault !== oldError) {
        finish('error');
      } else if (active) {
        g.confirmed = true;
        g.quiet = 0;
        report(g.progress || elapsed >= 3500 ? 'working' : 'thinking');
      } else if (g.confirmed || g.progress || g.stopped) {
        // The stop button can disappear temporarily between successive tools.
        if (!g.quiet) g.quiet = now;
        if (now - g.quiet >= 950) finish(g.stopped ? 'idle' : 'done');
        else schedule(250);
      } else if (elapsed >= 12000) {
        finish('idle');
      }
    }
    previous = latest;
    oldError = fault;
  }
  const handlers = new AbortController();
  const listen = (node, event, handler) => node.addEventListener(event, handler,
    {capture:true, passive:true, signal:handlers.signal});
  function sending() {
    oldError = firstVisible(document, errorQuery);
    start(false, latestAssistant());
    schedule(50);
  }
  listen(document, 'click', event => {
    const element = event.target;
    if (!(element instanceof Element)) return;
    if (element.closest(stopQuery)) {
      if (current) current.stopped = true;
      schedule(40);
    } else if (element.closest(sendQuery + ',button[data-testid="regenerate-button"]')) sending();
  });
  // A submitted form or the stop control also catches submission by keyboard without monitoring keys.
  listen(document, 'submit', event => {
    if (event.target instanceof Element && event.target.querySelector(composerQuery)) sending();
  });
  const observer = new MutationObserver(() => schedule());
  function watch() {
    observer.observe(document.documentElement, {childList:true, subtree:true, attributes:true,
      attributeFilter:['data-testid','aria-label','data-is-streaming','data-message-author-role','data-turn','hidden']});
    clearInterval(ticker);
    ticker = setInterval(() => schedule(0), 4000);
    scan();
  }
  function pause() {
    observer.disconnect();
    clearInterval(ticker);
    clearTimeout(scheduled);
    scheduled = null;
    if (current) finish('idle');
  }
  function cleanup() {
    current = null;
    pause();
    handlers.abort();
    port?.disconnect();
    port = null;
  }
  listen(window, 'popstate', () => schedule(40));
  listen(document, 'visibilitychange', () => schedule(0));
  listen(window, 'pagehide', pause);
  listen(window, 'pageshow', event => { if (event.persisted) watch(); });
  watch();
})();
