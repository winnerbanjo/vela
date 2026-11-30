/**
 * Vela auth client for the static app.
 *
 * In local development the pages are served from :3030 and the API from :5050,
 * so requests go to the API origin with credentials (the session cookie is on
 * localhost and shared by port). Deployments serve the API on the same origin,
 * or set window.VELA_API_BASE before this script loads.
 */
(function () {
  'use strict';

  var localHosts = ['localhost', '127.0.0.1'];
  var isLocal = localHosts.indexOf(location.hostname) !== -1 && location.port !== '5050';
  var base = typeof window.VELA_API_BASE === 'string'
    ? window.VELA_API_BASE.replace(/\/$/, '')
    : isLocal
      ? 'http://localhost:5050'
      : '';

  async function request(path, options) {
    var opts = options || {};
    var headers = opts.headers || {};
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

    var response = await fetch(base + path, {
      method: opts.method || 'GET',
      credentials: 'include',
      headers: headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
    });

    var text = await response.text();
    var data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (error) {
        data = { message: text };
      }
    }

    if (!response.ok) {
      var failure = new Error((data && data.message) || 'Something went wrong. Please try again.');
      failure.status = response.status;
      failure.code = data && data.code;
      failure.details = (data && data.details) || [];
      failure.body = data || {};
      throw failure;
    }

    return data;
  }

  function message(error) {
    if (!error) return 'Something went wrong. Please try again.';
    if (error.details && error.details.length) {
      var detail = error.details.map(function (item) { return item.message; }).join(' ');
      return detail || error.message;
    }
    return error.message || 'Something went wrong. Please try again.';
  }

  window.VelaAuth = {
    apiBase: base,
    isLocal: isLocal,
    request: request,
    message: message,
    options: function () {
      return request('/api/auth/register/options');
    },
    basicSignup: function (input) {
      return request('/api/auth/register/basic', { method: 'POST', body: input });
    },
    verifyOtp: function (email, code) {
      return request('/api/auth/register/verify-otp', {
        method: 'POST',
        body: { email: email, code: code }
      });
    },
    resendOtp: function (email) {
      return request('/api/auth/resend-otp', { method: 'POST', body: { email: email } });
    },
    reserveStore: function (input) {
      return request('/api/auth/register/store', { method: 'POST', body: input });
    },
    finalize: function (email) {
      return request('/api/auth/register/finalize', { method: 'POST', body: { email: email } });
    },
    login: function (email, password) {
      return request('/api/auth/login', {
        method: 'POST',
        body: { email: email, password: password }
      });
    },
    me: function () {
      return request('/api/auth/me');
    },
    logout: function () {
      return request('/api/auth/logout', { method: 'POST' });
    }
  };
})();
