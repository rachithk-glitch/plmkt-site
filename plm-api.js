/*
 * Connects the pages to the Apps Script backend and handles Google sign-in.
 * It provides the same google.script.run / google.script.url calls the pages were written with, so the
 * screens did not need rewriting. Every request carries the Google ID token; the server verifies it.
 */
(function () {
  'use strict';
  if (window.top !== window.self) { try { window.top.location = window.self.location; } catch (e) { document.documentElement.style.display = 'none'; } return; } // never run inside someone else's frame
  var CFG = window.PLM_CONFIG || {}, KEY = 'plm_idt', GIS = 'https://accounts.google.com/gsi/client';
  var onLogin = !!window.PLM_LOGIN_PAGE;

  /* The catalogue lives in catalog.html; the workspace is the front door at index.html */
  try {
    var q = new URLSearchParams(location.search);
    if (q.get('p') === 'catalog' && !/catalog\.html$/.test(location.pathname)) { location.replace(location.pathname.replace(/[^\/]*$/, '') + 'catalog.html' + location.hash); }
  } catch (e) {}

  function b64(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return decodeURIComponent(escape(atob(s))); }
  function decode(t) { try { return JSON.parse(b64(String(t).split('.')[1])); } catch (e) { return null; } }
  function stored() { try { return sessionStorage.getItem(KEY) || ''; } catch (e) { return ''; } }
  function valid(t) { var p = t && decode(t); return !!(p && p.exp && p.exp * 1000 - Date.now() > 90000); }
  function save(t) { try { sessionStorage.setItem(KEY, t); } catch (e) {} }
  function clear() { try { sessionStorage.removeItem(KEY); } catch (e) {} }

  var PLM = window.PLM = {
    hasToken: function () { return valid(stored()); },
    email: function () { var p = decode(stored()); return p && p.email || ''; },
    signOut: function () { clear(); try { google.accounts.id.disableAutoSelect(); } catch (e) {} },
    home: function () { return location.pathname.replace(/[^\/]*$/, '') || '/'; },
    goLogin: function () {
      if (onLogin) return;
      var next = location.pathname + location.search + location.hash;
      location.replace(PLM.home() + 'login.html?next=' + encodeURIComponent(next));
    },
    /** Draws Google's own button into an element. cb() runs once a token is stored. */
    renderButton: function (el, cb) {
      loadGis().then(function () {
        google.accounts.id.initialize({
          client_id: CFG.clientId, hd: CFG.domain, auto_select: false, cancel_on_tap_outside: true,
          callback: function (r) { if (r && r.credential) { save(r.credential); cb && cb(); } }
        });
        google.accounts.id.renderButton(el, { theme: 'outline', size: 'large', shape: 'rectangular', text: 'signin_with', logo_alignment: 'left', width: 320 });
      }, function () { el.innerHTML = '<p class="err">Could not load Google sign-in. Check your connection and try again.</p>'; });
    }
  };

  var gisP;
  function loadGis() {
    if (window.google && google.accounts && google.accounts.id) return Promise.resolve();
    if (!gisP) gisP = new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = GIS; s.async = true; s.onload = res; s.onerror = function () { gisP = null; rej(new Error('gis')); };
      document.head.appendChild(s);
    });
    return gisP;
  }

  /** A valid token, or quietly get a fresh one (the user is usually still signed in to Google), or send them to sign in. */
  var refreshing;
  function token() {
    var t = stored();
    if (valid(t)) return Promise.resolve(t);
    if (onLogin) return Promise.reject(new Error('Please sign in.'));
    if (refreshing) return refreshing;
    refreshing = loadGis().then(function () {
      return new Promise(function (res, rej) {
        var done = false, to = setTimeout(function () { if (!done) { done = true; rej(new Error('Please sign in.')); } }, 6000);
        google.accounts.id.initialize({
          client_id: CFG.clientId, hd: CFG.domain, auto_select: true, cancel_on_tap_outside: false,
          callback: function (r) { if (!done && r && r.credential) { done = true; clearTimeout(to); save(r.credential); res(r.credential); } }
        });
        google.accounts.id.prompt(function (n) { if (!done && (n.isNotDisplayed() || n.isSkippedMoment()) && !valid(stored())) { done = true; clearTimeout(to); rej(new Error('Please sign in.')); } });
      });
    }).then(function (t) { refreshing = null; return t; }, function (e) { refreshing = null; PLM.goLogin(); throw e; });
    return refreshing;
  }

  function post(fn, args, tok) {
    if (!CFG.api || /PASTE_YOUR/.test(CFG.api)) return Promise.reject(new Error('The site is not configured yet (config.js).'));
    return fetch(CFG.api, {
      method: 'POST', redirect: 'follow', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // a "simple" request: no CORS preflight
      body: JSON.stringify({ fn: fn, args: args, token: tok })
    }).then(function (r) { return r.text(); }).then(function (txt) {
      var j; try { j = JSON.parse(txt); } catch (e) { throw new Error('The server did not answer properly. Try again in a moment.'); }
      return j;
    });
  }

  function call(fn, args, retried) {
    return token().then(function (tok) { return post(fn, args, tok); }).then(function (j) {
      if (j.ok) return j.v;
      if (j.code === 'auth' && !retried) { clear(); return call(fn, args, true); }
      if (j.code === 'auth' || j.code === 'domain') { clear(); PLM.goLogin(); }
      else if (j.code === 'noaccess' && !onLogin) { PLM.goLogin(); }
      var e = new Error(j.e || 'Something went wrong'); e.code = j.code; throw e;
    });
  }

  function mk(ok, fail) {
    return new Proxy({}, { get: function (_, k) {
      if (k === 'withSuccessHandler') return function (f) { return mk(f, fail); };
      if (k === 'withFailureHandler') return function (f) { return mk(ok, f); };
      if (k === 'withUserObject') return function () { return mk(ok, fail); };
      return function () {
        var a = [].slice.call(arguments);
        call(String(k), a).then(function (v) { if (ok) ok(v); }, function (e) { if (fail) fail({ message: e.message, code: e.code }); else console.error(e); });
      };
    } });
  }
  window.google = window.google || {};
  window.google.script = { run: mk(null, null), url: { getLocation: function (cb) { var p = {}; new URLSearchParams(location.search).forEach(function (v, k) { p[k] = v; }); cb({ hash: location.hash.replace(/^#/, ''), parameter: p }); } } };
})();
