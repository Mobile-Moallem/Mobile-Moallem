// Mobile Moallem admin: editor sign-in (step 2) and the Security settings.
// Talks only to /api/admin/*. Builds the page with DOM calls (no innerHTML of server data).
(() => {
  "use strict";
  const app = document.getElementById("app");
  let state = null;
  let turnstileLoad = null;

  // ---------- tiny helpers ----------
  function h(tag, attrs = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, v);
    }
    for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return el;
  }
  const svg = path => {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); s.setAttribute("class", "icon");
    s.setAttribute("fill", "none"); s.setAttribute("stroke", "currentColor"); s.setAttribute("stroke-width", "1.8");
    s.setAttribute("stroke-linecap", "round"); s.setAttribute("stroke-linejoin", "round");
    for (const d of path.split("|")) { const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", d); s.append(p); }
    return s;
  };
  const ICONS = {
    passkey: "M8 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8Z|M2 21v-1a6 6 0 0 1 9-5.2|M17 12a3 3 0 1 1 0 6 3 3 0 0 1 0-6Z|M17 18v4|M17 20h2",
    totp: "M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z|M11 18h2|M12 7v4l2 1",
    sms: "M21 12a8 8 0 0 1-11.8 7L4 20l1.1-4.6A8 8 0 1 1 21 12Z|M8.5 12h.01|M12 12h.01|M15.5 12h.01",
    email: "M3 6h18v12H3z|m3 7 9 6 9-6",
    recovery: "M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-2|M8 9h8|M8 13h8|M8 17h5",
    shield: "M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3Z|m9 12 2 2 4-4",
    devices: "M3 5h14v10H3z|M7 19h6|M10 15v4|M19 9h2v10h-4v-2",
    lock: "M6 11h12v10H6z|M8 11V7a4 4 0 0 1 8 0v4",
    edit: "m15 5 4 4|M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15Z",
    flask: "M9 3h6|M10 3v6L4 19a1.5 1.5 0 0 0 1.3 2h13.4a1.5 1.5 0 0 0 1.3-2L14 9V3|M7 15h10",
    globe: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z|M3 12h18|M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z",
  };
  const METHOD = {
    passkey: { name: "Passkey", blurb: "Face ID, Touch ID, Windows Hello, your phone or a security key. Fastest and safest.", badge: "Recommended" },
    totp: { name: "Authenticator app", blurb: "6-digit codes from an app on your phone, like Google Authenticator, Microsoft Authenticator or 1Password." },
    sms: { name: "Text message", blurb: "We text a 6-digit code to your phone. Handy as a backup, but less safe than the others." },
    email: { name: "Email code", blurb: "We email a 6-digit code. Use an inbox only you can open." },
  };
  const fmtDate = ms => ms ? new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "never";
  const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));
  const passkeysSupported = () => typeof window.PublicKeyCredential === "function" && !!navigator.credentials?.create;

  async function api(path, body) {
    const init = body === undefined ? { credentials: "same-origin" } : { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    let response;
    try { response = await fetch("/api/admin/" + path, init); } catch { throw new Error("You seem to be offline. Check the connection and try again."); }
    let data = {};
    try { data = await response.json(); } catch {}
    if (!response.ok) throw new Error(data.error || "Something went wrong (" + response.status + ").");
    return data;
  }
  function toast(message, kind = "ok") {
    const t = document.getElementById("toast");
    t.textContent = message; t.dataset.kind = kind; t.hidden = false;
    clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, 4200);
  }
  function busy(button, on, label) {
    if (!button) return;
    if (on) { button.dataset.label = button.textContent; button.disabled = true; button.setAttribute("aria-busy", "true"); if (label) button.textContent = label; }
    else { button.disabled = false; button.removeAttribute("aria-busy"); if (button.dataset.label) button.textContent = button.dataset.label; }
  }
  const errorLine = () => h("p", { class: "form-error", role: "alert", hidden: true });
  const showError = (el, message) => { el.textContent = message; el.hidden = !message; };
  const codeInput = (id, label = "6-digit code") => h("label", { class: "field" }, h("span", {}, label),
    h("input", { id, name: "code", class: "code-input", inputmode: "numeric", autocomplete: "one-time-code", pattern: "[0-9 ]{6,7}", maxlength: "7", required: true, placeholder: "123456", spellcheck: "false" }));

  // ---------- environment ----------
  function showEnvironment(env) {
    const badge = document.getElementById("envBadge");
    if (!env) return;
    const label = { staging: "Staging", preview: "Preview", production: "Live", local: "Local" }[env.name] || env.name;
    badge.textContent = label; badge.dataset.env = env.name; badge.hidden = false;
    document.title = (env.name === "production" ? "" : "[" + label + "] ") + document.title.replace(/^\[[^\]]+\] /, "");
  }

  // ---------- Turnstile (Cloudflare's invisible bot check), only when the site has a key ----------
  function loadTurnstile() {
    if (!turnstileLoad) turnstileLoad = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true; s.onload = () => resolve(window.turnstile); s.onerror = () => reject(new Error("The Cloudflare security check could not load."));
      document.head.append(s);
    });
    return turnstileLoad;
  }
  async function turnstileToken(container) {
    if (!state?.turnstileSiteKey) return undefined;
    const ts = await loadTurnstile();
    return new Promise((resolve, reject) => {
      container.replaceChildren();
      ts.render(container, {
        sitekey: state.turnstileSiteKey, appearance: "interaction-only", theme: document.documentElement.dataset.theme === "dark" ? "dark" : "light",
        callback: token => resolve(token), "error-callback": () => reject(new Error("The security check failed. Reload and try again.")),
      });
    });
  }

  // ---------- views ----------
  function render(view) {
    app.replaceChildren(view);
    app.focus({ preventScroll: true });
  }
  async function load() {
    try { state = await api("status"); }
    catch (error) { render(h("section", { class: "card narrow center" }, h("h1", {}, "Can't reach the site"), h("p", {}, error.message), h("button", { class: "button", type: "button", onclick: load }, "Try again"))); return; }
    showEnvironment(state.environment);
    document.getElementById("barSignOut").hidden = !state.signedIn;
    const path = location.pathname.replace(/\/+$/, "");
    if (!state.signedIn) return render(signInView());
    if (!state.editor) return render(deniedView());
    if (state.enrolled && !state.verified) return render(verifyView());
    if (path === "/admin/verify") { location.replace("/#/projects"); return; }
    render(securityView());
  }

  function signInView() {
    const denied = new URLSearchParams(location.search).has("denied");
    return h("section", { class: "card narrow login" },
      h("div", { class: "crest" }, svg(ICONS.lock)),
      h("p", { class: "eyebrow" }, "Editors only"),
      h("h1", {}, "Sign in to edit"),
      h("p", { class: "lead" }, "Readers don't need an account. Editors sign in to add hymns, sync Hazzat and publish changes."),
      denied ? h("p", { class: "notice warn" }, "That account isn't an approved editor. Sign in with your editor email, or ask the site owner to add you.") : null,
      h("ol", { class: "steps" },
        h("li", {}, h("strong", {}, "Confirm your email"), h("span", {}, "Cloudflare sends you a code or uses your Google sign-in.")),
        h("li", {}, h("strong", {}, "Confirm it's you"), h("span", {}, "Use your passkey, phone or a code by email, if you have turned on two-step sign-in."))),
      h("a", { class: "button wide", href: "/signin" }, "Continue to sign in"),
      h("p", { class: "fine" }, "Your sign-in is checked by Cloudflare before it reaches the site. Never share your codes."));
  }

  function deniedView() {
    return h("section", { class: "card narrow" },
      h("p", { class: "eyebrow" }, "Not an editor"),
      h("h1", {}, "This account can't edit"),
      h("p", { class: "lead" }, "You're signed in as ", h("strong", {}, state.email), ", which isn't on the editor list for this site."),
      h("div", { class: "row" }, h("a", { class: "button", href: "/signout" }, "Use another account"), h("a", { class: "button ghost", href: "/" }, "Open the hymn library")));
  }

  // ----- step 2 -----
  function verifyView() {
    const methods = state.loginMethods || [];
    const error = errorLine();
    const done = () => {
      if (location.pathname.replace(/\/+$/, "") === "/admin/verify") location.replace("/#/projects");
      else { toast("Confirmed. Welcome back."); load(); }
    };
    const panels = [];

    if (methods.includes("passkey")) {
      const button = h("button", { class: "button wide", type: "button" }, svg(ICONS.passkey), "Use your passkey");
      button.addEventListener("click", async () => {
        showError(error, ""); busy(button, true, "Waiting for your passkey…");
        try {
          if (!passkeysSupported()) throw new Error("This browser can't use passkeys. Try another way below.");
          const options = await api("passkey/login-options", {});
          const pk = options.publicKey;
          const cred = await navigator.credentials.get({ publicKey: { ...pk, challenge: fromB64u(pk.challenge), allowCredentials: pk.allowCredentials.map(c => ({ ...c, id: fromB64u(c.id) })) } });
          if (!cred) throw new Error("No passkey was chosen.");
          await api("passkey/login", { challengeId: options.challengeId, id: cred.id, clientDataJSON: b64u(cred.response.clientDataJSON), authenticatorData: b64u(cred.response.authenticatorData), signature: b64u(cred.response.signature) });
          done();
        } catch (e) { showError(error, e.name === "NotAllowedError" ? "The passkey request was cancelled or timed out. Try again." : e.message); busy(button, false); }
      });
      panels.push(h("div", { class: "method-panel" }, button));
      setTimeout(() => button.focus(), 50);
    }

    if (methods.includes("totp")) {
      const form = h("form", { class: "method-panel", novalidate: true },
        h("h2", {}, svg(ICONS.totp), "Authenticator app"),
        h("p", { class: "muted" }, "Open your authenticator app and enter the code for Mobile Moallem."),
        h("div", { class: "inline-form" }, codeInput("totpCode"), h("button", { class: "button", type: "submit" }, "Confirm")));
      form.addEventListener("submit", async e => {
        e.preventDefault(); showError(error, "");
        const button = form.querySelector("button"); busy(button, true, "Checking…");
        try { await api("verify", { method: "totp", code: form.code.value }); done(); }
        catch (err) { showError(error, err.message); form.code.select(); busy(button, false); }
      });
      panels.push(form);
    }

    const targets = state.codeTargets || [];
    if (targets.length) {
      const robot = h("div", { class: "turnstile" });
      const codeForm = h("form", { class: "inline-form", hidden: true, novalidate: true }, codeInput("sentCode"), h("button", { class: "button", type: "submit" }, "Confirm"));
      const sentNote = h("p", { class: "muted", hidden: true });
      let challengeId = null;
      const sendButtons = targets.map(t => {
        const b = h("button", { class: "button ghost", type: "button" }, svg(ICONS[t.kind]), (t.kind === "sms" ? "Text " : "Email ") + t.target);
        b.addEventListener("click", async () => {
          showError(error, ""); busy(b, true, "Sending…");
          try {
            const token = await turnstileToken(robot);
            const r = await api("code/send", { factorId: t.id, turnstileToken: token });
            challengeId = r.challengeId; sentNote.textContent = "We sent a code to " + r.sentTo + ". It works for 10 minutes."; sentNote.hidden = false;
            codeForm.hidden = false; codeForm.code.value = ""; codeForm.code.focus();
          } catch (err) { showError(error, err.message); }
          busy(b, false);
        });
        return b;
      });
      codeForm.addEventListener("submit", async e => {
        e.preventDefault(); showError(error, "");
        const button = codeForm.querySelector("button"); busy(button, true, "Checking…");
        try { await api("verify", { method: "code", challengeId, code: codeForm.code.value }); done(); }
        catch (err) { showError(error, err.message); busy(button, false); }
      });
      panels.push(h("div", { class: "method-panel" }, h("h2", {}, svg(ICONS.sms), "Get a code"), h("div", { class: "row" }, sendButtons), robot, sentNote, codeForm));
    }

    const recovery = h("form", { class: "method-panel recovery", hidden: true, novalidate: true },
      h("h2", {}, svg(ICONS.recovery), "Recovery code"),
      h("p", { class: "muted" }, "Each recovery code works once. After you use one, add a new passkey or phone."),
      h("div", { class: "inline-form" }, h("label", { class: "field" }, h("span", {}, "Recovery code"), h("input", { name: "code", autocomplete: "off", autocapitalize: "characters", spellcheck: "false", placeholder: "ABCDE-23456", required: true })), h("button", { class: "button", type: "submit" }, "Confirm")));
    recovery.addEventListener("submit", async e => {
      e.preventDefault(); showError(error, "");
      const button = recovery.querySelector("button"); busy(button, true, "Checking…");
      try { await api("verify", { method: "recovery", code: recovery.code.value }); done(); }
      catch (err) { showError(error, err.message); busy(button, false); }
    });
    const lost = h("button", { class: "link-button", type: "button" }, "Lost your phone or passkey? Use a recovery code");
    lost.addEventListener("click", () => { recovery.hidden = false; lost.hidden = true; recovery.code.focus(); });

    return h("section", { class: "card narrow" },
      h("div", { class: "crest" }, svg(ICONS.shield)),
      h("p", { class: "eyebrow" }, "Step 2 of 2"),
      h("h1", {}, "Confirm it's you"),
      h("p", { class: "lead" }, "Signed in as ", h("strong", {}, state.email), ". One more step keeps the hymn library safe."),
      error, ...panels, recovery,
      h("div", { class: "row spread" }, lost, h("a", { class: "link-button", href: "/signout" }, "Sign out")));
  }

  // ----- Security settings -----
  function securityView() {
    const env = state.environment || {};
    const setup = new URLSearchParams(location.search).has("setup");
    const on = state.enrolled;
    const envText = {
      staging: ["You're on the Staging site", "Edits here go to the staging copy of the library. Try changes here first, then push them to the live site once they look right."],
      preview: ["You're on a preview", "Previews share the staging copy of the library. Nothing here reaches the live site."],
      production: ["You're on the Live site", "Everyone sees changes here. Test bigger edits on Staging first."],
      local: ["You're on a local preview", "This copy of the library is only on this computer. Codes are printed in the terminal instead of being sent."],
    }[env.name] || ["Environment: " + env.name, ""];
    const otherSite = env.name === "production" ? { href: env.stagingUrl + "/admin/", label: "Open Staging to test", icon: ICONS.flask } : { href: env.liveUrl + "/", label: "Open the Live site", icon: ICONS.globe };

    const hero = h("section", { class: "card hero" },
      h("div", {},
        h("p", { class: "eyebrow" }, "Admin"),
        h("h1", {}, "Security & sign-in"),
        h("p", { class: "lead" }, "Signed in as ", h("strong", {}, state.email))),
      h("div", { class: "env-card", "data-env": env.name }, h("strong", {}, envText[0]), h("span", {}, envText[1])),
      h("div", { class: "row" },
        h("a", { class: "button", href: "/#/projects" }, svg(ICONS.edit), "Open editor"),
        h("a", { class: "button ghost", href: otherSite.href, rel: "noopener" }, svg(otherSite.icon), otherSite.label),
        h("a", { class: "button ghost", href: "/signout" }, "Sign out")));

    const statusPill = h("span", { class: "pill", "data-on": String(on) }, on ? "On" : state.required ? "Required" : "Off");
    const intro = on
      ? "When you sign in, you'll confirm it's you with one of the ways below. Add a second way as a backup."
      : state.required
        ? "Two-step sign-in is required on this site. Add a way to confirm it's you to keep editing."
        : "Turn on two-step sign-in so a stolen email code alone can't change the hymn library.";
    const tiles = Object.entries(METHOD).map(([kind, m]) => {
      const available = kind === "passkey" ? passkeysSupported() : state.methodsAvailable?.[kind];
      const why = kind === "passkey" ? "This browser can't make passkeys." : "Not set up on this site yet. See the setup guide.";
      const button = h("button", { class: "button small", type: "button", disabled: !available }, "Add");
      button.addEventListener("click", () => ({ passkey: addPasskey, totp: addTotp, sms: () => addCode("sms"), email: () => addCode("email") })[kind](button));
      return h("li", { class: "tile" + (available ? "" : " off") },
        h("div", { class: "tile-head" }, h("span", { class: "tile-icon" }, svg(ICONS[kind])), h("strong", {}, m.name), m.badge ? h("span", { class: "tag" }, m.badge) : null),
        h("p", {}, m.blurb), available ? null : h("p", { class: "fine" }, why), button);
    });

    const list = (state.factors || []).map(f => {
      const rename = h("button", { class: "link-button", type: "button" }, "Rename");
      const remove = h("button", { class: "link-button danger", type: "button" }, "Remove");
      rename.addEventListener("click", async () => {
        const label = prompt("New name", f.label); if (!label) return;
        try { await api("factors/rename", { id: f.id, label }); toast("Renamed."); load(); } catch (e) { toast(e.message, "error"); }
      });
      remove.addEventListener("click", async () => {
        const last = (state.factors || []).length === 1;
        if (!confirm(last ? "Remove your only way? Two-step sign-in will turn off and your recovery codes stop working." : `Remove “${f.label}”?`)) return;
        try { await api("factors/remove", { id: f.id }); toast("Removed."); load(); } catch (e) { toast(e.message, "error"); }
      });
      return h("li", { class: "factor" },
        h("span", { class: "tile-icon" }, svg(ICONS[f.kind])),
        h("div", { class: "factor-text" }, h("strong", {}, f.label), h("span", { class: "muted" }, [f.label === METHOD[f.kind].name ? "" : METHOD[f.kind].name, f.target].filter(Boolean).join(" · ") || "Ready to use"),
          h("span", { class: "fine" }, "Added " + fmtDate(f.createdAt) + " · Last used " + fmtDate(f.lastUsedAt))),
        h("div", { class: "factor-actions" }, rename, remove));
    });

    const twoStep = h("section", { class: "card", id: "two-step" },
      h("div", { class: "section-head" }, h("h2", {}, svg(ICONS.shield), "Two-step sign-in"), statusPill),
      setup && !on ? h("p", { class: "notice warn" }, "Add a way to confirm it's you before you continue editing.") : null,
      h("p", { class: "muted" }, intro),
      list.length ? h("ul", { class: "factor-list", "aria-label": "Your sign-in ways" }, list) : null,
      h("h3", {}, list.length ? "Add another way" : "Choose a way"),
      h("ul", { class: "tiles" }, tiles));

    const recovery = on ? h("section", { class: "card" },
      h("div", { class: "section-head" }, h("h2", {}, svg(ICONS.recovery), "Recovery codes"), h("span", { class: "pill", "data-on": String(state.recoveryCodesLeft > 2) }, state.recoveryCodesLeft + " left")),
      h("p", { class: "muted" }, "If you lose your phone or passkey, a recovery code lets you in once. Keep them somewhere safe, like a password manager."),
      h("button", { class: "button ghost", type: "button", onclick: async e => {
        if (!confirm("Make new recovery codes? Your old ones will stop working.")) return;
        busy(e.currentTarget, true, "Making codes…");
        try { const r = await api("recovery/regenerate", {}); showRecoveryCodes(r.recoveryCodes); } catch (err) { toast(err.message, "error"); }
        busy(e.currentTarget, false);
      } }, "Make new recovery codes")) : null;

    const sessions = state.verified ? h("section", { class: "card" },
      h("div", { class: "section-head" }, h("h2", {}, svg(ICONS.devices), "Where you're signed in")),
      h("p", { class: "muted" }, `Confirmed on ${state.activeSessions} ${state.activeSessions === 1 ? "device" : "devices"}. This one is confirmed until ${fmtDate(state.session?.until)}.`),
      h("button", { class: "button ghost danger", type: "button", onclick: async () => {
        if (!confirm("Sign out of two-step on every device, including this one?")) return;
        try { await api("sessions/revoke", {}); location.href = "/signout"; } catch (err) { toast(err.message, "error"); }
      } }, "Sign out everywhere")) : null;

    const EVENT = { signin: "Signed in", "verify-failed": "Wrong code or passkey", "factor-added": "Added", "factor-removed": "Removed", "code-sent": "Code sent", "recovery-used": "Used a recovery code", "recovery-renewed": "Made new recovery codes", "signed-out-everywhere": "Signed out everywhere" };
    const events = (state.events || []).length ? h("section", { class: "card" },
      h("div", { class: "section-head" }, h("h2", {}, svg(ICONS.lock), "Recent activity")),
      h("ul", { class: "events" }, state.events.map(e => h("li", { "data-bad": String(e.action === "verify-failed") },
        h("span", {}, (EVENT[e.action] || e.action) + (e.detail ? " · " + e.detail : "")), h("time", { datetime: new Date(e.at).toISOString() }, fmtDate(e.at))))),
      h("p", { class: "fine" }, "Don't recognise something? Sign out everywhere and tell the site owner.")) : null;

    return h("div", { class: "stack" }, hero, twoStep, recovery, sessions, events);
  }

  // ---------- dialogs for adding a way ----------
  function dialog(title, ...body) {
    const close = h("button", { class: "icon-button", type: "button", "aria-label": "Close" }, "×");
    const d = h("dialog", { class: "sheet", "aria-labelledby": "dlgTitle" }, h("div", { class: "sheet-head" }, h("h2", { id: "dlgTitle" }, title), close), ...body);
    close.addEventListener("click", () => d.close());
    d.addEventListener("close", () => d.remove());
    document.body.append(d); d.showModal();
    return d;
  }
  const nameField = (value) => h("label", { class: "field" }, h("span", {}, "Name it so you can tell them apart"), h("input", { name: "label", maxlength: "60", value, autocomplete: "off" }));

  async function finishEnroll(result, d, what) {
    d?.close();
    if (result.recoveryCodes) showRecoveryCodes(result.recoveryCodes, what);
    else { toast(what + " added."); load(); }
  }

  function addPasskey() {
    const error = errorLine();
    const form = h("form", { class: "sheet-body", novalidate: true },
      h("p", { class: "muted" }, "Your device will ask for your face, fingerprint, PIN or security key. Nothing about your face or fingerprint is sent to us."),
      nameField(/iPhone|iPad/.test(navigator.userAgent) ? "iPhone" : /Android/.test(navigator.userAgent) ? "Android phone" : /Mac/.test(navigator.userAgent) ? "Mac" : /Windows/.test(navigator.userAgent) ? "Windows PC" : "Passkey"),
      error, h("button", { class: "button wide", type: "submit" }, "Create passkey"));
    const d = dialog("Add a passkey", form);
    form.addEventListener("submit", async e => {
      e.preventDefault(); showError(error, "");
      const button = form.querySelector("[type=submit]"); busy(button, true, "Waiting for your device…");
      try {
        const options = await api("passkey/register-options", { label: form.label.value });
        const pk = options.publicKey;
        const cred = await navigator.credentials.create({ publicKey: { ...pk, challenge: fromB64u(pk.challenge), user: { ...pk.user, id: fromB64u(pk.user.id) }, excludeCredentials: pk.excludeCredentials.map(c => ({ ...c, id: fromB64u(c.id) })) } });
        if (!cred) throw new Error("No passkey was made.");
        const result = await api("passkey/register", { challengeId: options.challengeId, id: cred.id, clientDataJSON: b64u(cred.response.clientDataJSON), attestationObject: b64u(cred.response.attestationObject) });
        finishEnroll(result, d, "Passkey");
      } catch (err) {
        showError(error, err.name === "InvalidStateError" ? "This device already has a passkey for your account." : err.name === "NotAllowedError" ? "The request was cancelled or timed out." : err.message);
        busy(button, false);
      }
    });
  }

  async function addTotp(trigger) {
    busy(trigger, true);
    let setup;
    try { setup = await api("totp/setup", { label: "Authenticator app" }); } catch (e) { toast(e.message, "error"); busy(trigger, false); return; }
    busy(trigger, false);
    const error = errorLine();
    let qr = null;
    try { const q = window.qrcode(0, "M"); q.addData(setup.uri); q.make(); qr = h("img", { class: "qr", src: q.createDataURL(5, 2), alt: "QR code for your authenticator app", width: "220", height: "220" }); } catch {}
    const key = setup.secret.match(/.{1,4}/g).join(" ");
    const copy = h("button", { class: "link-button", type: "button" }, "Copy key");
    copy.addEventListener("click", async () => { try { await navigator.clipboard.writeText(setup.secret); toast("Key copied."); } catch { toast("Select the key and copy it.", "error"); } });
    const form = h("form", { class: "sheet-body", novalidate: true },
      h("ol", { class: "steps compact" },
        h("li", {}, h("strong", {}, "Scan this with your authenticator app"), h("span", {}, "On this phone? ", h("a", { href: setup.uri }, "Open it in your authenticator app"), " instead."))),
      qr ? h("div", { class: "qr-wrap" }, qr) : null,
      h("details", { class: "manual" }, h("summary", {}, "Can't scan? Type the key"), h("p", {}, h("code", { class: "secret" }, key), " ", copy)),
      codeInput("enrollTotp", "Enter the 6-digit code it shows"), nameField("Authenticator app"), error,
      h("button", { class: "button wide", type: "submit" }, "Turn on"));
    const d = dialog("Add an authenticator app", form);
    form.addEventListener("submit", async e => {
      e.preventDefault(); showError(error, "");
      const button = form.querySelector("[type=submit]"); busy(button, true, "Checking…");
      try {
        const result = await api("totp/confirm", { challengeId: setup.challengeId, code: form.code.value, label: form.label.value });
        finishEnroll(result, d, "Authenticator app");
      } catch (err) { showError(error, err.message); busy(button, false); }
    });
  }

  function addCode(kind) {
    const email = kind === "email";
    const error = errorLine();
    const robot = h("div", { class: "turnstile" });
    let challengeId = null;
    const step1 = h("form", { class: "sheet-body", novalidate: true },
      h("p", { class: "muted" }, email ? "We'll email a code to check the address." : "We'll text a code to check the number. Message and data rates may apply."),
      h("label", { class: "field" }, h("span", {}, email ? "Email address" : "Mobile number with country code"),
        email ? h("input", { name: "target", type: "email", autocomplete: "email", required: true, value: state.email, inputmode: "email" })
              : h("input", { name: "target", type: "tel", autocomplete: "tel", required: true, placeholder: "+1 555 123 4567", inputmode: "tel" })),
      nameField(email ? "Email" : "My phone"), robot, error,
      h("button", { class: "button wide", type: "submit" }, "Send code"));
    const step2 = h("form", { class: "sheet-body", hidden: true, novalidate: true },
      h("p", { class: "muted sent" }), codeInput("enrollCode"),
      h("button", { class: "button wide", type: "submit" }, "Confirm"),
      h("button", { class: "link-button", type: "button", onclick: () => { step2.hidden = true; step1.hidden = false; } }, "Change it or resend"));
    const d = dialog(email ? "Add email codes" : "Add text message codes", step1, step2);
    step1.addEventListener("submit", async e => {
      e.preventDefault(); showError(error, "");
      const button = step1.querySelector("[type=submit]"); busy(button, true, "Sending…");
      try {
        const token = await turnstileToken(robot);
        const r = await api("code/enroll", { kind, target: step1.target.value, label: step1.label.value, turnstileToken: token });
        challengeId = r.challengeId;
        step2.querySelector(".sent").textContent = "We sent a code to " + r.sentTo + ".";
        step1.hidden = true; step2.hidden = false; step2.append(error); step2.code.focus();
      } catch (err) { showError(error, err.message); }
      busy(button, false);
    });
    step2.addEventListener("submit", async e => {
      e.preventDefault(); showError(error, "");
      const button = step2.querySelector("[type=submit]"); busy(button, true, "Checking…");
      try { finishEnroll(await api("code/enroll-confirm", { challengeId, code: step2.code.value }), d, email ? "Email codes" : "Text message codes"); }
      catch (err) { showError(error, err.message); busy(button, false); }
    });
  }

  function showRecoveryCodes(codes, what) {
    const text = "Mobile Moallem recovery codes (" + location.host + ")\nEach code works once.\n\n" + codes.join("\n") + "\n";
    const copy = h("button", { class: "button ghost", type: "button" }, "Copy");
    copy.addEventListener("click", async () => { try { await navigator.clipboard.writeText(text); toast("Copied."); } catch { toast("Select the codes and copy them.", "error"); } });
    const download = h("a", { class: "button ghost", download: "mobile-moallem-recovery-codes.txt", href: URL.createObjectURL(new Blob([text], { type: "text/plain" })) }, "Download");
    const saved = h("input", { type: "checkbox", id: "savedCodes" });
    const done = h("button", { class: "button wide", type: "button", disabled: true }, "Done");
    saved.addEventListener("change", () => { done.disabled = !saved.checked; });
    const d = dialog(what ? what + " added — save your recovery codes" : "Your new recovery codes",
      h("div", { class: "sheet-body" },
        h("p", { class: "muted" }, "If you lose your phone or passkey, each of these lets you in once. You won't see them again."),
        h("ol", { class: "codes" }, codes.map(c => h("li", {}, h("code", {}, c)))),
        h("div", { class: "row" }, copy, download),
        h("label", { class: "check" }, saved, " I saved these somewhere safe"), done));
    d.addEventListener("cancel", e => { if (!saved.checked) e.preventDefault(); });
    d.addEventListener("close", () => { URL.revokeObjectURL(download.href); toast(what ? "Two-step sign-in is on." : "New recovery codes saved."); load(); });
    done.addEventListener("click", () => d.close());
  }

  document.addEventListener("DOMContentLoaded", load);
})();
