// Free / Pro status, shared by every page of the app.
//   ProPlan.isPro()          -> true when Pro is on
//   ProPlan.set(on)          turn the Pro preview on or off (for every page)
//   ProPlan.onChange(fn)     fn(isPro) when another tab or page changes it
// Until app store purchases exist, Pro is a free "Try Pro" preview kept in the browser's
// memory. Store purchases will plug in here (isPro will also check the receipt), so the
// pages don't need to change.
(function (root) {
  'use strict';
  const KEY = 'smm-plan';
  // Older pages kept their own switches: Hum to Piano used `plan`, Photo to Sheet Music
  // used `smm-full-preview`. Any of them being on counts as Pro, and is moved to KEY.
  const OLD = [['plan', 'pro'], ['smm-full-preview', '1']];
  const ls = () => { try { return root.localStorage || null; } catch (e) { return null; } };
  const get = (k) => { try { const s = ls(); return s ? s.getItem(k) : null; } catch (e) { return null; } };
  const put = (k, v) => { try { const s = ls(); if (!s) return; if (v == null) s.removeItem(k); else s.setItem(k, v); } catch (e) {} };

  function migrate() {
    const old = OLD.some(([k, v]) => get(k) === v);
    if (old && get(KEY) == null) put(KEY, 'pro');
    OLD.forEach(([k]) => put(k, null));
  }
  migrate();

  let memory = null; // used when the browser won't keep anything (private mode, blocked storage)
  const api = {
    isPro() {
      const v = get(KEY);
      return v != null ? v === 'pro' : memory === 'pro';
    },
    set(on) {
      memory = on ? 'pro' : 'free';
      put(KEY, on ? 'pro' : null);
    },
    onChange(fn) {
      if (!root.addEventListener) return;
      // Another tab changed it
      root.addEventListener('storage', (e) => { if (e.key === KEY || e.key == null) fn(api.isPro()); });
      // Came back to this page with the Back button after changing it on another page
      root.addEventListener('pageshow', (e) => { if (e.persisted) fn(api.isPro()); });
    },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ProPlan = api;
})(typeof window !== 'undefined' ? window : globalThis);
