// Client-side bridge injected into every served Epiphany artifact at /a/_bridge.js.
export const BRIDGE_JS = `(function () {
  var boot = window.__hub || {};
  var match = /^\\/a\\/([^/]+)/.exec(location.pathname);
  var id = boot.id || (match ? decodeURIComponent(match[1]) : '');
  var base = '/api/artifacts/' + encodeURIComponent(id);
  // The page is sandboxed and carries no sign-in: this pass is all it has, and it opens only this artifact's bridge.
  var pass = boot.t ? 't=' + encodeURIComponent(boot.t) : '';
  var filesBase = boot.t
    ? ('/a/' + encodeURIComponent(id) + '/~' + encodeURIComponent(boot.t) + '/~files')
    : (base + '/files');
  // The page's own datasets are read through its pass, like the files beside it.
  var dataBase = boot.t
    ? ('/a/' + encodeURIComponent(id) + '/~' + encodeURIComponent(boot.t) + '/~data')
    : (base + '/data');
  var queryBase = boot.t
    ? ('/a/' + encodeURIComponent(id) + '/~' + encodeURIComponent(boot.t) + '/~query')
    : (base + '/query');
  function withPass(url) {
    if (!pass || url.indexOf('/~') >= 0) return url;
    return url + (url.indexOf('?') < 0 ? '?' : '&') + pass;
  }

  async function req(url, opts) {
    var res = await fetch(withPass(url), Object.assign({ credentials: 'omit' }, opts));
    var body = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      var err = new Error(body.error || ('Request failed: ' + res.status));
      err.status = res.status;
      throw err;
    }
    return body;
  }

  window.hub = {
    // What the page may know of itself: { id, title, scope, version, latest, capabilities, readOnly }.
    artifact: Object.assign({ id: id }, boot.about || {}),
    shared: false,
    // Datasets pushed into this artifact from the hub (artifact.data). Read only; no capability needed.
    data: {
      list: async function () {
        var r = await req(dataBase);
        return r.datasets;
      },
      get: async function (name) {
        var r = await req(dataBase + '/' + encodeURIComponent(String(name)));
        return r.value;
      },
      // cb(value, info) now and on every change. A name follows one dataset; '*' or nothing follows all
      // (info.name says which). Returns a function that stops listening.
      on: function (name, cb) {
        if (typeof name === 'function') { cb = name; name = '*'; }
        var one = name && name !== '*' ? String(name) : '';
        if (!boot.t) {
          // No pass (opened outside the hub's frame): ask once.
          (one ? req(dataBase + '/' + encodeURIComponent(one)).then(function (r) { cb(r.value, r); })
               : req(dataBase).then(function () {})).catch(function () {});
          return function () {};
        }
        var es = new EventSource(dataBase + '-stream' + (one ? ('?name=' + encodeURIComponent(one)) : ''));
        es.addEventListener('data', function (ev) {
          try { var d = JSON.parse(ev.data); cb(d.removed ? undefined : d.value, d); } catch (_) {}
        });
        return function () { es.close(); };
      },
    },
    store: {
      get: async function (key) {
        var r = await req(base + '/store/' + encodeURIComponent(String(key)));
        return r.value;
      },
      set: async function (key, value) {
        var r = await req(base + '/store/' + encodeURIComponent(String(key)), {
          method: 'PUT',
          headers: { 'Content-Type': 'text/plain' },
          body: JSON.stringify({ value: value }),
        });
        return r.value;
      },
      list: async function () {
        var r = await req(base + '/store');
        return r.items;
      },
      remove: async function (key) {
        await req(base + '/store/' + encodeURIComponent(String(key)), { method: 'DELETE' });
      },
    },
    files: {
      list: async function () {
        var r = await req(filesBase);
        return r.files;
      },
      read: async function (name, opts) {
        var res = await fetch(withPass(filesBase + '/' + encodeURIComponent(String(name))), { credentials: 'omit' });
        if (!res.ok) {
          var errBody = await res.json().catch(function () { return {}; });
          var err = new Error(errBody.error || ('Request failed: ' + res.status));
          err.status = res.status;
          throw err;
        }
        if (opts && opts.as === 'bytes') return new Uint8Array(await res.arrayBuffer());
        if (opts && opts.as === 'blob') return res.blob();
        if (opts && opts.as === 'json') return res.json();
        return res.text();
      },
      write: async function (name, data, opts) {
        var isRaw = typeof data === 'string'
          || (typeof Blob !== 'undefined' && data instanceof Blob)
          || data instanceof ArrayBuffer
          || ArrayBuffer.isView(data);
        var body = isRaw ? data : JSON.stringify(data);
        var type = (opts && opts.type) || (typeof data === 'string' ? 'text/plain; charset=utf-8' : (isRaw ? 'application/octet-stream' : 'application/json; charset=utf-8'));
        return req(filesBase + '/' + encodeURIComponent(String(name)), {
          method: 'PUT',
          headers: { 'Content-Type': type },
          body: body,
        });
      },
      remove: function (name) {
        return req(filesBase + '/' + encodeURIComponent(String(name)), {
          method: 'DELETE',
        });
      },
    },
    submit: function (data) {
      return req(base + '/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ data: data }),
      });
    },
    ask: function (prompt, opts) {
      var payload = Object.assign({ prompt: prompt }, opts || {});
      return req(base + '/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify(payload),
      });
    },
    live: function (source, cb) {
      var plugin = null;
      if (source && typeof source === 'object' && source.plugin) {
        plugin = String(source.plugin);
      } else if (typeof source === 'string' && source.indexOf('plugin:') === 0) {
        plugin = source.slice(7);
      }
      var qs = plugin
        ? ('?plugin=' + encodeURIComponent(plugin))
        : (source ? ('?source=' + encodeURIComponent(String(source))) : '');
      var es = new EventSource(withPass(base + '/live' + qs));
      es.addEventListener(plugin ? 'plugin' : 'scroll', function (ev) {
        try { cb(JSON.parse(ev.data)); } catch (_) {}
      });
      return function () { es.close(); };
    },
    query: function (kind, params) {
      var p = new URLSearchParams(Object.assign({}, params || {}, { kind: String(kind || '') }));
      return req(queryBase + '?' + p.toString());
    },
  };
})();
`
