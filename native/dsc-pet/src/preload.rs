/// Initialization script injected before page scripts (`pet/preload.cjs` parity + M10 console/heartbeat hooks).
/// Exposes exact `window.dscPet = { on, send, move, press, menu, config }` queueing early messages
/// until `on(fn)` is registered, coalesces high-frequency `cursor` messages per animation frame (S11),
/// forwards `console.warn`/`console.error`/`error`/`unhandledrejection` logs (deduped up to 100 entries,
/// max 500 chars), and emits a lightweight periodic heartbeat.
pub const PRELOAD_SCRIPT: &str = r#"(function () {
  if (window.dscPet) return;

  var listener = null;
  var queue = [];
  var pendingCursor = null;
  var cursorRaf = 0;

  function invoke(cmd, payload) {
    try {
      var internals = window.__TAURI_INTERNALS__;
      if (internals && typeof internals.invoke === 'function') {
        return internals.invoke(cmd, payload || {});
      }
    } catch (_) {}
    return Promise.resolve(null);
  }

  function deliver(msg) {
    if (!listener) {
      queue.push(msg);
      return;
    }
    if (msg && msg.type === 'cursor') {
      pendingCursor = msg;
      if (!cursorRaf) {
        cursorRaf = requestAnimationFrame(function () {
          cursorRaf = 0;
          var next = pendingCursor;
          pendingCursor = null;
          if (next && listener) {
            try { listener(next); } catch (_) {}
          }
        });
      }
      return;
    }
    try { listener(msg); } catch (_) {}
  }

  Object.defineProperty(window, '__dscPetRecv', {
    value: deliver,
    enumerable: false,
    configurable: false,
    writable: false
  });

  var send = function (message) {
    if (!message || typeof message !== 'object') return;
    invoke('dsc_send', { message: message }).catch(function () {});
  };

  Object.defineProperty(window, 'dscPet', {
    value: Object.freeze({
      on: function (fn) {
        listener = fn;
        var items = queue.splice(0);
        for (var i = 0; i < items.length; i++) {
          deliver(items[i]);
        }
      },
      send: send,
      move: function (x, y, walk) {
        send({ type: 'move', x: x, y: y, walk: !!walk });
      },
      press: function (on) {
        send({ type: 'press', on: !!on });
      },
      menu: function () {
        send({ type: 'menu' });
      },
      config: function () {
        return invoke('dsc_config', {}).catch(function () { return null; });
      }
    }),
    enumerable: true,
    configurable: false,
    writable: false
  });

  // Forward console warn/error and uncaught errors to host (deduped up to 100 entries, 500 chars max).
  var LOG_LIMIT = 500;
  var MAX_LOGS = 100;
  var sentLogs = new Set();

  function formatArgs(args) {
    var parts = [];
    for (var i = 0; i < args.length; i++) {
      var v = args[i];
      if (v instanceof Error) {
        parts.push(v.stack || v.message || String(v));
      } else if (typeof v === 'object' && v !== null) {
        try { parts.push(JSON.stringify(v)); } catch (_) { parts.push(String(v)); }
      } else {
        parts.push(String(v));
      }
    }
    return parts.join(' ');
  }

  function forwardLog(level, text) {
    var line = String(text || '').slice(0, LOG_LIMIT);
    if (!line || sentLogs.has(line) || sentLogs.size >= MAX_LOGS) return;
    sentLogs.add(line);
    send({ type: 'log', level: level === 'error' ? 'error' : 'warn', text: line });
  }

  ['warn', 'error'].forEach(function (level) {
    var orig = console[level];
    if (typeof orig !== 'function') return;
    console[level] = function () {
      try { forwardLog(level, formatArgs(arguments)); } catch (_) {}
      return orig.apply(this, arguments);
    };
  });

  window.addEventListener('error', function (event) {
    var msg = (event && (event.message || (event.error && event.error.message))) || 'uncaught error';
    forwardLog('error', msg);
  });

  window.addEventListener('unhandledrejection', function (event) {
    var reason = event && event.reason;
    var msg = reason instanceof Error ? (reason.stack || reason.message) : String(reason || 'unhandledrejection');
    forwardLog('error', 'unhandledrejection: ' + msg);
  });

  // Periodic lightweight heartbeat so host/runtime can detect silent renderer freezes (M10).
  setInterval(function () {
    invoke('dsc_heartbeat', {}).catch(function () {});
  }, 10000);
})();"#;
