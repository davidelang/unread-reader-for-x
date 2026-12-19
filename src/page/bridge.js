/**
 * Runs in the page's main world at document_start, before x.com installs
 * its own fetch wrapper. Requests the reader makes go back through that
 * wrapper so X can attach a fresh x-client-transaction-id. The content
 * script never sees cookies beyond the csrf token X already puts on requests.
 */
(function xFollowingReaderBridge() {
  if (window.__xfrBridge) return;
  window.__xfrBridge = true;

  const KEEP = ["authorization", "x-csrf-token", "x-twitter-auth-type", "x-twitter-client-language"];

  function headersToObject(headers) {
    const out = {};
    if (!headers) return out;
    if (typeof Headers !== "undefined" && headers instanceof Headers) {
      headers.forEach((value, key) => {
        out[String(key).toLowerCase()] = value;
      });
      return out;
    }
    if (Array.isArray(headers)) {
      for (const pair of headers) {
        if (pair) out[String(pair[0]).toLowerCase()] = pair[1];
      }
      return out;
    }
    if (typeof headers === "object") {
      for (const [key, value] of Object.entries(headers)) out[String(key).toLowerCase()] = value;
    }
    return out;
  }

  function requestUrl(input) {
    if (typeof input === "string") return input;
    if (input && typeof input.url === "string") return input.url;
    return "";
  }

  function pickedHeaders(headers) {
    const source = headersToObject(headers);
    const out = {};
    for (const key of KEEP) {
      if (source[key]) out[key] = source[key];
    }
    return out;
  }

  function publish(message) {
    window.postMessage({ source: "xfr-page", ...message }, window.location.origin);
  }

  function observeFilter(url, method, body) {
    if (!url || !url.includes("/i/api/")) return;
    if (/\.(?:jpg|jpeg|png|gif|webp|mp4)(?:$|\?)|twimg\.com|\/media\//i.test(url)) return;
    if (!/filter|mute|topic|prefer|feedback|dismiss|grok|home|timeline/i.test(url)) return;
    publish({
      type: "captured-filter",
      url,
      method,
      body: typeof body === "string" ? body.slice(0, 50000) : null,
    });
  }

  function observe(input, init) {
    const url = requestUrl(input);
    const method = (init && init.method) || (input && input.method) || "GET";
    const headerSource = init?.headers || (typeof Request !== "undefined" && input instanceof Request ? input.headers : null);
    const headers = headersToObject(headerSource);
    if (headers["x-xfr-internal"] === "1") return;
    let body = typeof init?.body === "string" ? init.body : null;
    observeFilter(url, method, body);
    if (!url.includes("/i/api/graphql/")) return;
    if (body && body.length > 200000) body = body.slice(0, 200000);
    publish({
      type: "captured-request",
      url,
      method,
      body,
      headers: pickedHeaders(headers),
    });
    if (body == null && typeof Request !== "undefined" && input instanceof Request) {
      input
        .clone()
        .text()
        .then((text) => {
          if (!text) return;
          publish({
            type: "captured-request",
            url,
            method,
            body: text.slice(0, 200000),
            headers: pickedHeaders(headers),
          });
        })
        .catch(() => {});
    }
  }

  function stripInternal(init) {
    if (!init || !init.headers) return init;
    const headers = headersToObject(init.headers);
    if (headers["x-xfr-internal"] !== "1") return init;
    delete headers["x-xfr-internal"];
    return { ...init, headers };
  }

  function reinstall() {
    const current = window.fetch;
    if (!current || current.__xfr) return;
    function wrapped(input, init) {
      try {
        observe(input, init);
      } catch {
        /* capture must never break X */
      }
      return current.call(this, input, stripInternal(init));
    }
    wrapped.__xfr = true;
    window.fetch = wrapped;
  }

  reinstall();
  const reinstallTimer = window.setInterval(reinstall, 500);
  window.setTimeout(() => window.clearInterval(reinstallTimer), 20000);

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const originalSend = XMLHttpRequest.prototype.send;
  const xhrMeta = new WeakMap();

  XMLHttpRequest.prototype.open = function open(method, url, ...rest) {
    xhrMeta.set(this, { method, url: String(url || ""), headers: {} });
    return originalOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.setRequestHeader = function setRequestHeader(name, value) {
    const meta = xhrMeta.get(this);
    if (meta) meta.headers[String(name).toLowerCase()] = value;
    return originalSetHeader.call(this, name, value);
  };
  XMLHttpRequest.prototype.send = function send(body) {
    try {
      const meta = xhrMeta.get(this);
      if (meta && meta.headers["x-xfr-internal"] !== "1") {
        const text = typeof body === "string" ? body.slice(0, 200000) : null;
        observeFilter(meta.url, meta.method, text);
      }
      if (meta && meta.url.includes("/i/api/graphql/") && meta.headers["x-xfr-internal"] !== "1") {
        const text = typeof body === "string" ? body.slice(0, 200000) : null;
        publish({
          type: "captured-request",
          url: meta.url,
          method: meta.method,
          body: text,
          headers: pickedHeaders(meta.headers),
        });
      }
    } catch {
      /* ignore */
    }
    return originalSend.call(this, body);
  };

  function notifyNavigate() {
    publish({ type: "navigate", path: window.location.pathname });
  }
  const originalPush = history.pushState;
  const originalReplace = history.replaceState;
  history.pushState = function pushState(...args) {
    const result = originalPush.apply(this, args);
    notifyNavigate();
    return result;
  };
  history.replaceState = function replaceState(...args) {
    const result = originalReplace.apply(this, args);
    notifyNavigate();
    return result;
  };
  window.addEventListener("popstate", notifyNavigate);

  function readCookie(name) {
    for (const part of document.cookie.split(";")) {
      const eq = part.indexOf("=");
      if (eq === -1) continue;
      if (part.slice(0, eq).trim() === name) {
        try {
          return decodeURIComponent(part.slice(eq + 1).trim());
        } catch {
          return part.slice(eq + 1).trim();
        }
      }
    }
    return null;
  }

  window.addEventListener("message", (event) => {
    if (event.origin !== window.location.origin || event.source !== window) return;
    const data = event.data;
    if (data && data.source === "xfr-content" && data.type === "bridge-ping") {
      // Read-only liveness answer for the unpacked-only Testing panel.
      publish({ type: "bridge-pong" });
      return;
    }
    if (!data || data.source !== "xfr-content" || !data.id) return;
    if (data.type === "list-scripts") {
      const urls = new Set();
      for (const script of document.scripts) {
        if (script.src && script.src.includes("abs.twimg.com") && script.src.endsWith(".js")) urls.add(script.src);
      }
      for (const link of document.querySelectorAll('link[href$=".js"]')) {
        if (link.href && link.href.includes("abs.twimg.com")) urls.add(link.href);
      }
      publish({ type: "list-scripts-result", id: data.id, urls: [...urls] });
      return;
    }
    if (data.type !== "graphql") return;
    const headers = { ...(data.headers || {}) };
    const csrf = readCookie("ct0");
    if (csrf) headers["x-csrf-token"] = csrf;
    reinstall();
    const activeFetch = window.fetch;
    activeFetch
      .call(window, data.url, {
        method: data.method || "POST",
        credentials: "include",
        headers,
        body: data.body || undefined,
      })
      .then(async (response) => {
        const body = await response.text();
        publish({
          type: "graphql-result",
          id: data.id,
          ok: response.ok,
          status: response.status,
          body,
        });
      })
      .catch((error) => {
        publish({
          type: "graphql-result",
          id: data.id,
          ok: false,
          error: error && error.message ? error.message : "Page fetch failed",
        });
      });
  });
})();
