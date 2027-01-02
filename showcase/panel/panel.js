// The panel that opens from the menu bar or tray icon: a sidebar of pages. Home (what's going on) and Memory,
// then a page per group of settings: Model, Appearance, Speaking, Listening, Shortcuts, General, Second brain, and What's new.
// The sidecar owns every value: it sends the whole state when the panel opens and after each change, and the
// panel sends back the same actions the menu used ({type:'menu', id}). Opened in a plain browser it shows a
// labelled preview with sample data instead.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const TAURI = window.__TAURI__?.core?.invoke;
  const invoke = TAURI ?? preview();
  const send = (msg) => invoke('sidecar_send', { msg }).catch(() => {});
  const hide = () => invoke('panel_hide').catch(() => {});
  // An action from the menu's list. away: it happens on the desktop, so the panel steps aside first.
  const act = (id, away = false) => { if (away) hide(); send({ type: 'menu', id }); };

  let state = null, tab = 'home', deferred = false;
  // What's open in the panel itself: a key field (provider id, 'fish' or 'gemini'), the row action waiting for its
  // Confirm, each long list's page (pg) and how many rows fit on one (per, measured), Memory's tab and its search.
  const ui = { key: null, kind: {}, arm: null, add: { label: '', url: '', key: '', images: false }, addSent: null, pg: {}, per: {}, base: {}, rec: null, mtab: 'facts', tabs: {}, q: '', bindShown: new Set() };
  let armTimer = 0;
  const disarm = () => { clearTimeout(armTimer); if (ui.arm) { ui.arm = null; return true; } return false; };

  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'on') for (const [ev, f] of Object.entries(v)) n.addEventListener(ev, f);
      else if (k.startsWith('aria-') || k === 'role' || k.startsWith('data-')) n.setAttribute(k, String(v));
      else n[k] = v;
    }
    n.append(...kids.flat().filter((c) => c != null && c !== false));
    return n;
  };
  const btn = (label, onclick, { kind = 'ghost', k, disabled, wide, aria, title } = {}) =>
    el('button', { className: `px btn ${kind}${wide ? ' wide' : ''}`, type: 'button', textContent: label, disabled, title, 'data-k': k, 'aria-label': aria, on: { click: onclick } });
  const link = (label, onclick, { k, danger, aria, disabled } = {}) =>
    el('button', { className: `link${danger ? ' danger' : ''}`, type: 'button', textContent: label, 'data-k': k, 'aria-label': aria, disabled, on: { click: onclick } });
  // A row's action, played out: the row steps out, then the action goes. Re-rendering brings the list in line.
  // A block opening in place grows into its room and fades in; closing, the reverse. Marked with data-anim (its id).
  const shown = (n) => !n.hidden && n.getClientRects().length > 0;
  function grow(n, open) {
    if (REDUCED.matches || !shown(n)) return Promise.resolve();
    const h = n.offsetHeight, gap = parseFloat(getComputedStyle(n.parentElement).rowGap) || 0;
    n.classList.remove('appear', 'vanish'); void n.offsetWidth; n.classList.add(open ? 'appear' : 'vanish');
    const shut = { height: '0px', marginTop: `${-gap}px` }, full = { height: `${h}px`, marginTop: '0px' };
    n.style.overflow = 'hidden';
    return n.animate(open ? [shut, full] : [full, shut], { duration: open ? 200 : 160, easing: 'cubic-bezier(.2, .8, .2, 1)', fill: open ? 'none' : 'forwards' })
      .finished.catch(() => {}).then(() => { n.style.overflow = ''; if (open) n.classList.remove('appear'); });
  }
  // Closes the open block `id` (animated), then runs then().
  const shutBlock = (id, then) => { const n = document.querySelector(`.pane [data-anim="${CSS.escape(id)}"]`); return n && shown(n) ? grow(n, false).then(then) : then(); };
  // The key field under a row: opens (closing another first), or closes if it's the one open.
  function toggleKey(id) {
    const prev = ui.key;
    if (prev === id) return closeKey();
    const open = () => { ui.key = id; render(`key-${id}`); };
    return prev ? shutBlock(`key-${prev}`, open) : open();
  }
  function closeKey() {
    const id = ui.key;
    if (!id) return;
    shutBlock(`key-${id}`, () => { if (ui.key === id) { ui.key = null; render(`addkey:${id}`); } });
  }
  // A row being removed dissolves out, then leaves the list at once (the rows below step up as it goes, so no empty
  // gap waits for the sidecar). Until the new state drops it, every redraw keeps it out, so it never blinks back; if
  // the removal didn't happen after a few seconds, it returns.
  const gone = new Map(); // the row's action key → when to give up on it
  const rowOf = (k) => document.querySelector(`.pane [data-k="${CSS.escape(k)}"]`)?.closest('li');
  const keepGone = () => { for (const [k, until] of gone) { if (Date.now() > until) gone.delete(k); else rowOf(k)?.classList.add('gone'); } };
  const leave = (from, id) => {
    const k = from.dataset.k, row = from.closest('li');
    if (k) gone.set(k, Date.now() + 4000);
    row?.classList.add('leaving');
    setTimeout(() => { row?.classList.add('gone'); act(id); }, REDUCED.matches ? 0 : 190);
    setTimeout(() => { if (k && gone.delete(k) && rowOf(k)) render(); }, 4100);
  };
  // Asks first in the same spot: the first press turns it into Confirm (for 4 s), the second does it.
  const armed = (label, yes, k, id, aria) => {
    const on = ui.arm === k;
    const b = el('button', { className: 'link danger arm', type: 'button', 'data-k': k, 'aria-pressed': String(on), 'aria-label': on ? `Confirmer : ${aria}` : aria },
      el('span', { className: 'no', textContent: label, 'aria-hidden': 'true' }), el('span', { className: 'yes', textContent: yes, 'aria-hidden': 'true' }));
    b.addEventListener('click', () => {
      if (ui.arm === k) { disarm(); b.setAttribute('aria-pressed', 'false'); return leave(b, id); }
      clearTimeout(armTimer); ui.arm = k; render(k);
      armTimer = setTimeout(() => { if (ui.arm === k) { ui.arm = null; render(); } }, 4000);
    });
    return b;
  };
  // A row's tick (done) or X (forget, drop) asks first, like Quit: pressed, it turns into Confirm in place while the
  // row's other button steps aside; pressed again it goes, left alone for 4 s it goes back.
  const PIX = {
    tick: [[0, 3], [1, 4], [2, 5], [3, 4], [4, 3], [5, 2], [6, 1]],
    x: [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [6, 6], [6, 0], [5, 1], [4, 2], [2, 4], [1, 5], [0, 6]],
  };
  const pix = (name) => `<svg viewBox="0 0 14 14" width="14" height="14" shape-rendering="crispEdges" fill="currentColor">${PIX[name].map(([x, y]) => `<rect x="${x * 2}" y="${y * 2}" width="2" height="2"/>`).join('')}</svg>`;
  // Asking, it has no tooltip: the word on it says what it does.
  const armIcon = (b, on) => { b.setAttribute('aria-pressed', String(on)); b.setAttribute('aria-label', on ? `Confirmer : ${b.dataset.aria}` : b.dataset.aria); if (on) b.removeAttribute('data-tip'); else b.dataset.tip = b.dataset.name; };
  const calmIcons = () => { for (const o of document.querySelectorAll('.pane .ibtn[aria-pressed="true"]')) armIcon(o, false); };
  function iconArmed(icon, tip, k, id, aria) {
    const no = el('span', { className: 'no', 'aria-hidden': 'true' });
    no.innerHTML = pix(icon);
    const b = el('button', { className: `link ibtn${icon === 'x' ? ' danger' : ''}`, type: 'button', 'data-k': k, 'data-name': tip, 'data-aria': aria },
      no, el('span', { className: 'yes', textContent: 'Confirmer', 'aria-hidden': 'true' }));
    armIcon(b, ui.arm === k);
    b.addEventListener('click', () => {
      if (ui.arm === k) { disarm(); return leave(b, id); }
      const text = document.querySelector('.pane .arm[aria-pressed="true"]');
      disarm(); calmIcons(); if (text) render(k);
      const me = document.querySelector(`.pane [data-k="${CSS.escape(k)}"]`) ?? b;
      ui.arm = k; armIcon(me, true); hideTip();
      armTimer = setTimeout(() => { if (ui.arm !== k) return; ui.arm = null; const n = document.querySelector(`.pane [data-k="${CSS.escape(k)}"]`); if (n) armIcon(n, false); }, 4000);
    });
    return b;
  }
  // No title: the section is alone in its tab, which names it.
  const group = (title, desc, n, ...kids) => el('div', { className: 'group' },
    el('div', { className: 'ghead' }, title ? el('h2', {}, title, n != null ? el('span', { className: 'n', textContent: String(n) }) : null) : null, desc ? el('p', { textContent: desc }) : null),
    ...kids);
  // A page's tabs (Memory, Model, Appearance, Listening): one part of the page at a time. tabs: [id, label]; pick(id) switches.
  const tabRow = (label, panel, tabs, on, pick) => el('div', { className: 'tabs', role: 'tablist', 'aria-label': label }, tabs.map(([id, text]) => el('button', {
    className: 'tab', type: 'button', role: 'tab', id: `tab-${id}`, 'aria-selected': String(on === id), 'aria-controls': panel, tabIndex: on === id ? 0 : -1, 'data-k': `tab-${id}`,
    on: { click: () => { if (on !== id) { pick(id); disarm(); render(`tab-${id}`); } } },
  }, text)));
  // The tab picked on a page: the one kept from before when it's still offered, else the first.
  const pageTab = (page, tabs, first = tabs[0][0]) => (tabs.some(([id]) => id === ui.tabs[page]) ? ui.tabs[page] : first);
  const tabPanel = (id, on, ...kids) => el('div', { className: 'tabpanel', role: 'tabpanel', id, 'aria-labelledby': `tab-${on}` }, ...kids);
  const toggle = (label, hint, on, onflip, k) => el('div', { className: 'setting' },
    el('span', { id: `lbl-${k}` }, label, hint ? el('small', { textContent: hint, className: hint.length > 52 ? 'wrap' : '' }) : null), // a long hint wraps instead of running off the row
    el('button', { className: 'px switch', type: 'button', role: 'switch', 'aria-checked': String(!!on), 'aria-labelledby': `lbl-${k}`, 'data-k': k, on: { click: onflip } }));
  // tips: { value: text } shown in a tooltip on hover or keyboard focus, and read out as the option's description.
  const picks = (label, list, value, pick, k, tips = null) => el('div', { className: 'picks', role: 'radiogroup', 'aria-label': label },
    list.map(([v, text]) => el('button', {
      className: 'px chord', type: 'button', role: 'radio', 'aria-checked': String(v === value), tabIndex: v === value ? 0 : -1, 'data-k': `${k}:${v}`,
      'data-tip': tips?.[v] ?? null, 'aria-describedby': tips?.[v] ? `tip-${k}-${v}` : null,
      on: { click: () => v !== value && pick(v) },
    }, el('span', { className: 'px cap', textContent: text }), tips?.[v] ? el('span', { className: 'sr-only', id: `tip-${k}-${v}`, textContent: tips[v] }) : null)));

  // ---- tooltip: one box, by whatever has a data-tip under the pointer or keyboard focus ----
  // It can be hovered (it sits right against its control), Esc closes it, and it never covers its control.
  let tipFor = null, tipTimer = 0;
  const tipBox = () => $('tip');
  function showTip(target, own = null) {
    clearTimeout(tipTimer);
    const t = tipBox(), text = own ?? target.dataset.tip;
    if (!text) return;
    if (tipFor !== target) { t.textContent = text; t.classList.remove('in'); void t.offsetWidth; t.classList.add('in'); }
    tipFor = target; t.hidden = false;
    const r = target.getBoundingClientRect(), gut = 12;
    // Fit the text, up to 300px (or the window): a one-word tip gets a small card.
    t.style.maxWidth = `${Math.min(300, innerWidth - gut * 2)}px`;
    const w = t.offsetWidth, h = t.offsetHeight, below = r.bottom + 6 + h <= innerHeight - 8;
    const x = Math.round(Math.min(Math.max(r.left, gut), innerWidth - gut - w)), y = Math.round(below ? r.bottom + 6 : r.top - 6 - h);
    t.style.left = `${x}px`; t.style.top = `${y}px`;
    // The frame can be what "fixed" is measured from (its open/close effects): correct by where it actually landed.
    const at = t.getBoundingClientRect();
    t.style.left = `${x + (x - Math.round(at.left))}px`; t.style.top = `${y + (y - Math.round(at.top))}px`;
  }
  function hideTip(soon = false) {
    clearTimeout(tipTimer);
    if (soon) { tipTimer = setTimeout(() => hideTip(), 120); return; }
    tipFor = null; const t = tipBox(); if (t) t.hidden = true;
  }
  // A description cut to one line ("…") shows in full: on hover, and when its row's control has keyboard focus.
  const clipped = (n) => (n && n.scrollWidth > n.clientWidth ? n.textContent : null);
  document.addEventListener('pointerover', (e) => {
    const d = e.target.closest?.('.setting > span small, .ghead p');
    if (d) { const full = clipped(d); if (full) d.dataset.tip = full; else delete d.dataset.tip; }
  }, true);
  document.addEventListener('pointerover', (e) => { const x = e.target.closest?.('[data-tip]'); if (x) showTip(x); else if (e.target.closest?.('#tip')) clearTimeout(tipTimer); });
  document.addEventListener('pointerout', (e) => { if (e.target.closest?.('[data-tip], #tip') && !e.relatedTarget?.closest?.('[data-tip], #tip')) hideTip(true); });
  document.addEventListener('focusin', (e) => {
    const x = e.target.closest?.('[data-tip]');
    if (x && x.matches(':focus-visible')) return showTip(x);
    const full = !x && e.target.matches?.(':focus-visible') ? clipped(e.target.closest?.('.setting')?.querySelector(':scope > span small')) : null;
    if (full) showTip(e.target, full); else hideTip();
  });
  document.addEventListener('focusout', () => hideTip(true));

  const ago = (at) => {
    const s = Math.max(0, (Date.now() - at) / 1000);
    if (s < 45) return 'à l’instant';
    if (s < 3600) return `${Math.round(s / 60)} min`;
    if (s < 86400) return `${Math.round(s / 3600)} h`;
    return new Date(at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  };
  const REDUCED = matchMedia('(prefers-reduced-motion: reduce)');
  const tokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  // Why pick each voice model: a line under the choice, and more in its tooltip with the cost.
  const WHY = { 'drama-3': 'Plus d’émotion. Plus lent, et ça coûte plus cher.', 's2.1-pro': 'Rythme naturel. Moins d’émotion, ça coûte moins cher.' };
  const WHY_LONG = {
    'drama-3': 'Le plus expressif : chuchotements, rires et vraie excitation. Il parle plus lentement, avec des pauses entre les phrases.',
    's2.1-pro': 'Un rythme naturel et plus rapide. Les émotions passent seulement en douceur.',
  };
  // A spoken reply is about 200 characters (1 to 3 short sentences), so 100 replies are about 20,000. The offer's
  // last day is shown in Pacific time, as Fish states it (it ends Dec 1, 00:00 PT).
  const price = (c) => {
    const per100 = (perM) => `$${(perM * 0.02).toFixed(2)}`;
    const promo = c.promo && Date.now() < Date.parse(c.promo.until)
      ? ` (${per100(c.promo.perM)} jusqu’au ${new Date(Date.parse(c.promo.until) - 1).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'America/Los_Angeles' })})` : '';
    return `${c.perM} $ le million de caractères : environ ${per100(c.perM)} les 100 réponses${promo}. Facturé sur ton compte Fish Audio.`;
  };
  // Gemini's two: a reply is about 12 seconds of speech, so 100 replies are about 20 minutes.
  const GEMINI_WHY = { 'gemini-3.8-flash-lite-tts': 'Rapide. Coûte moins cher.', 'gemini-3.8-flash-tts': 'Qualité studio. Coûte plus cher.' };
  const GEMINI_WHY_LONG = {
    'gemini-3.8-flash-lite-tts': 'Le plus rapide et le moins cher : parfait pour les réponses de tous les jours.',
    'gemini-3.8-flash-tts': 'La meilleure qualité vocale de Google, avec plus d’émotion.',
  };
  const geminiPrice = (c) => `Environ ${(c.per10s * 120).toFixed(2)} $ les 100 réponses, facturé sur ton compte Google AI Studio (il y a une offre gratuite).`;
  const where = () => (state?.os === 'mac' ? 'dans ton Trousseau d’accès' : state?.os === 'win' ? 'dans Windows, chiffrée pour ton compte' : state?.os === 'linux' ? 'dans ton trousseau de clés' : 'sur cet ordinateur');

  // ---------------------------------------------------------------- header
  function head() {
    const s = state.status;
    $('led').className = `led${s.state === 'ready' ? ' on' : s.state === 'busy' ? ' busy' : ''}`;
    const now = $('now');
    now.replaceChildren(el('b', { textContent: s.text }), state.model ? ` · ${state.model.name}` : s.state === 'off' ? ' · Connecte-toi dans la page Modèle' : '');
    now.title = now.textContent;
    $('ver').textContent = `v${state.version}`;
    updateButton();
    react();
    // The sidebar marks a page that needs you: no account to answer with.
    mark('model', s.state === 'off' ? 'non connecté' : null);
  }
  // One button for updates, updated in place (not rebuilt) so it keeps focus: Check for updates, then Update to x
  // (it downloads, installs and restarts), then Done. "Up to date" shows for a few seconds after a check.
  const FRESH = 6000;
  let freshTimer = 0;
  function updateButton() {
    const u = state.update, b = $('head-update'), v = u.available;
    const fresh = u.result?.ok && Date.now() - (u.result.at ?? 0) < FRESH;
    const [label, aria, kind, off] =
      u.done ? ['Terminé', `Jarvis ${u.done} est installé. Redémarrage`, 'ghost', true]
      : u.installing ? ['Mise à jour…', `Installation de Jarvis ${v}`, 'ghost', true]
      : v ? (u.page ? [`Obtenir ${v}`, `Ouvrir la page de téléchargement de Jarvis ${v}`, 'primary', false] : [`Passer à ${v}`, `Installer Jarvis ${v} et redémarrer`, 'primary', false])
      : u.checking ? ['Vérification…', 'Recherche de mises à jour', 'ghost', true]
      : u.result?.off ? ['Mises à jour off', 'Les mises à jour sont désactivées dans cette version', 'ghost', true]
      : fresh ? ['À jour', `Jarvis ${state.version} est à jour`, 'ghost', true]
      : u.result ? ['Revérifier', 'Impossible de vérifier les mises à jour. Réessaie', 'ghost', false]
      : ['Rechercher des mises à jour', 'Rechercher des mises à jour', 'ghost', false];
    b.hidden = false; b.textContent = label; b.disabled = off;
    b.className = `px btn mini ${kind}`;
    b.setAttribute('aria-label', aria);
    b.title = u.result && !u.result.ok && !v && !u.checking ? u.result.error ?? 'Impossible de vérifier les mises à jour.' : '';
    clearTimeout(freshTimer);
    if (fresh) freshTimer = setTimeout(() => state && updateButton(), FRESH - (Date.now() - u.result.at) + 50);
  }
  $('head-update').addEventListener('click', () => act(state?.update?.available ? 'install_update' : 'update'));
  // Quit asks first: the first press turns it into Confirm for 4 s, the second quits.
  const quitB = $('head-quit');
  let quitTimer = 0;
  const unarmQuit = () => { clearTimeout(quitTimer); quitB.setAttribute('aria-pressed', 'false'); quitB.setAttribute('aria-label', 'Quitter Jarvis'); };
  quitB.addEventListener('click', () => {
    if (quitB.getAttribute('aria-pressed') === 'true') { unarmQuit(); act('quit'); return; }
    quitB.setAttribute('aria-pressed', 'true'); quitB.setAttribute('aria-label', 'Confirmer : quitter Jarvis');
    quitTimer = setTimeout(unarmQuit, 4000);
  });
  function mark(page, why) {
    const b = $(`nav-${page}`);
    b.classList.toggle('flag', !!why);
    let sr = b.querySelector('.sr-only');
    if (why && !sr) b.append(sr = el('span', { className: 'sr-only' }));
    if (sr) { if (why) sr.textContent = ` (${why})`; else sr.remove(); }
  }

  // ---------------------------------------------------------------- live Jarvis
  // The same LED renderer as on the desktop and in the setup guide, drawn small: one in the header (Jarvis
  // you have, reacting to what's going on) and one per look on the Appearance page. One loop draws them all,
  // only while the panel is up and each canvas is on screen.
  const LED = [[4, 16, 18], [14, 92, 96], [40, 196, 184], [120, 255, 226], [230, 255, 250]];
  const live = new Set();
  let pointer = null; // the cursor in page px, for their eyes
  addEventListener('pointermove', (e) => { pointer = [e.clientX, e.clientY]; }, { passive: true });
  document.addEventListener('mouseleave', () => { pointer = null; });
  const ACT_SECS = { hype: 2.8, upset: 3.4, wave: 3.1, remind: 3.1, motivate: 3.1 };
  const POSES = {
    think: (t) => ({ arms: 1, tl: [-0.08, 0.5 + Math.sin(t * 2) * 0.03], tr: [0.98, 0.34], mouth: Math.sin(t * 0.9) > 0.6 ? 'o' : 'flat', brow: 'raised' }),
    concerned: () => ({ arms: 0.7, tl: [-0.45, 0.95], tr: [0.45, 0.95], mouth: 'frown', brow: 'raised' }),
  };
  // A Jarvis on a canvas of w×h CSS px: the one on screen at half scale (the app's unit, every dot half size), so
  // each size shows its own art (the full face, the small one, the pointer) at its real size next to the others.
  const ZOOM = 0.5, UNIT = 340;
  function liveJarvis(canvas, w, h, { look = 'jarvis', y = 0.56, form = 'default' } = {}) {
    if (!window.Jarvis?.ditherKit) return null;
    const dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d');
    const z = ZOOM, unit = UNIT;
    w /= z; h /= z;
    const env = {
      w, h, dpr, t: 0, unit, transparent: true, spawn: { x: w / 2, y: h * y },
      safe: { left: 0, right: 0, top: 0, bottom: 0 }, mouse: { x: w / 2, y: h * y, inside: false, active: false }, sleepy: 0, reduced: REDUCED.matches,
    };
    let K = null, clock = 0, actUntil = 0;
    const me = {
      pose: null, look, form,
      kit: Jarvis.ditherKit({
        id: 'panel', label: 'Panel', matrix: true, pixel: 1.3, glow: 0.55, speed: 80, pal: LED,
        // busy: no acts of its own; pose: whatever's going on, except while it's acting something out.
        plugin: (kit) => { K = kit; return { busy: () => true, pose: () => (clock < actUntil ? null : POSES[me.pose]?.(clock) ?? null) }; },
      }).create(env),
      act(name) { if (!K || REDUCED.matches) return; K.startAct(name); actUntil = clock + (ACT_SECS[name] ?? 3); },
      setLook(l) { if (l === me.look) return; me.look = l; me.kit.setLook(l); },
      setForm(f) { if (f === me.form) return; me.form = f; me.kit.setForm(f); },
      appear(v = 'materialize') { me.kit.appear(REDUCED.matches ? 'crt' : v, w / 2, h * y); },
      step(dt) {
        clock += dt; env.t += dt; env.reduced = REDUCED.matches;
        // Eyes on the cursor, wherever it is in the panel; looking ahead when it's away.
        const r = canvas.getBoundingClientRect();
        if (pointer) Object.assign(env.mouse, { x: (pointer[0] - r.left) / z, y: (pointer[1] - r.top) / z, inside: true, active: true });
        else Object.assign(env.mouse, { x: w * 1.6, y: h * y, inside: true, active: true });
        me.kit.update(dt, env);
        ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.setTransform(dpr * z, 0, 0, dpr * z, 0, 0);
        ctx.save(); me.kit.draw(ctx, env); ctx.restore();
      },
    };
    me.kit.setLook(look); me.kit.setForm(form); me.kit.resize(env);
    me.kit.mover.anchor = { x: w / 2, y: h * y, r: 1.5 };
    me.kit.vanish(null, true);
    live.add({ me, canvas });
    return me;
  }
  let lastFrame = 0;
  function loop(now) {
    requestAnimationFrame(loop);
    const dt = Math.min(1 / 30, (now - (lastFrame || now)) / 1000); lastFrame = now;
    if (document.hidden || $('frame').classList.contains('shut')) return;
    for (const { me, canvas } of live) if (canvas.isConnected && canvas.offsetParent) me.step(dt);
  }
  requestAnimationFrame(loop);

  // The header's Jarvis: your look, reacting to what's going on. A short line beside it when something changes.
  // The same size and detail as the look tiles (fewer dots than that and the faces turn to noise).
  const avatar = liveJarvis($('avatar'), 100, 74, { y: 0.55 });
  const QUIPS = { jarvis: 'À ton service.', glayos: 'Ah, parfait. Un nouveau cobaye.', ultren: 'Sans artifice. On commence ?', sarah: 'Salut, ravie de te rencontrer !', adrian: 'Allez, on y va.', rita: 'On se met au travail ?' };
  let quipTimer = 0, seen = { look: null, update: null, opened: 0 };
  function quip(text, secs = 2.6) {
    const q = $('saying'), n = $('by');
    clearTimeout(quipTimer);
    q.textContent = text; q.classList.add('on'); n.classList.add('quiet');
    quipTimer = setTimeout(() => { q.classList.remove('on'); n.classList.remove('quiet'); }, secs * 1000);
  }
  function react() {
    if (!avatar) return;
    avatar.pose = state.busy ? 'think' : state.status.state === 'off' ? 'concerned' : null;
    if (seen.look && state.look !== seen.look) { avatar.setLook(state.look); avatar.act('wave'); quip(QUIPS[state.look] ?? 'Salut !'); }
    else avatar.setLook(state.look);
    avatar.setForm(state.size);
    if (state.update.available && state.update.available !== seen.update && seen.look) { avatar.act('hype'); quip(`Jarvis ${state.update.available} est arrivé !`); }
    seen.look = state.look; seen.update = state.update.available;
  }

  // ---------------------------------------------------------------- Home
  function home() {
    const u = state.update;
    const mac = state.os === 'mac';
    return [
      el('div', { className: 'group' },
        el('h2', { className: 'sr-only', textContent: 'Actions' }),
        el('div', { className: 'actions' },
          // askKeys: the type-to-ask shortcut (a tap of two modifier keys), so it can be learnt from the button.
          btn('Demander', () => act('ask', true), { kind: u.available ? 'ghost' : 'primary', k: 'ask', disabled: state.busy,
            aria: state.askKeys ? `Demander à ${state.name}, ou appuie sur ${state.askKeys} n’importe où` : `Demander à ${state.name}`, title: state.askKeys ? `Ou appuie sur ${state.askKeys} n’importe où` : null }),
          btn('Afficher la liste', () => act('list', true), { k: 'list' }),
          state.snap ?? mac ? btn('Question sur une zone', () => act('snap', true), { k: 'snap' }) : null,
          state.busy ? btn('Arrêter', () => act('stop'), { k: 'stop' }) : btn('Nouvelle discussion', () => act('new'), { k: 'new', disabled: !state.canNew, aria: 'Démarrer une nouvelle conversation' }),
          mac ? null : btn(`Afficher ${state.name}`, () => act('show', true), { k: 'show' }))),
      recentList(),
    ].flat();
  }
  function recentList() {
    const { box, nav } = paged('recent', state.recent, (r) => el('li', { className: `item ${r.kind}` },
      el('span', { className: 'mark', 'aria-hidden': 'true' }),
      el('span', { className: 'text', dir: 'auto', textContent: r.kind === 'ask' ? `“${r.text}”` : r.text, title: r.text }),
      el('span', { className: 'meta', textContent: ago(r.at) })), { label: 'Récents' });
    return [
      el('div', { className: 'group paged' }, el('div', { className: 'ghead' }, el('h2', { textContent: 'Récents' })), box),
      foot(state.usage ? el('p', { className: 'usage', textContent: `Aujourd’hui : ${state.usage.requests} requête${state.usage.requests > 1 ? 's' : ''} · ${tokens(state.usage.tokens)} jetons` }) : null, nav),
    ];
  }

  // ---------------------------------------------------------------- pages of a long list
  // As many rows as fit (measured after drawing, see fit()), the rest a page away with the arrows in the footer.
  const EMPTY = 'Rien pour l’instant…';
  // pin: the index of a row that must stay in view (an open key field), whatever page that puts it on.
  function paged(key, items, row, { label, empty = EMPTY, id, pin = -1 } = {}) {
    const per = ui.per[key] ?? 8, pages = Math.max(1, Math.ceil(items.length / per));
    if (pin >= 0) ui.pg[key] = Math.floor(pin / per);
    const pg = ui.pg[key] = Math.min(Math.max(0, ui.pg[key] ?? 0), pages - 1);
    const shown = items.slice(pg * per, pg * per + per);
    const box = el('div', { className: 'pagebox', 'data-pager': key, id },
      shown.length ? el('ul', { className: 'list', 'aria-label': label }, shown.map(row)) : el('p', { className: 'empty', textContent: empty }));
    return { box, nav: pages > 1 ? pager(key, pg, pages, label) : null };
  }
  function pager(key, pg, pages, label) {
    const go = (d) => {
      ui.pg[key] = pg + d; disarm();
      // Keep focus on an arrow that still works at the end of the list.
      const edge = pg + d === 0 || pg + d === pages - 1;
      refresh(`${key}:${edge ? (d < 0 ? 'next' : 'prev') : d < 0 ? 'prev' : 'next'}`);
    };
    return el('div', { className: 'pager', role: 'group', 'aria-label': `${label} : page ${pg + 1} sur ${pages}` },
      btn('‹', () => go(-1), { kind: 'ghost mini', k: `${key}:prev`, disabled: pg === 0, aria: 'Page précédente' }),
      el('span', { className: 'pnum', textContent: `${pg + 1} / ${pages}`, 'aria-hidden': 'true' }),
      btn('›', () => go(1), { kind: 'ghost mini', k: `${key}:next`, disabled: pg === pages - 1, aria: 'Page suivante' }));
  }
  // The page's footer: something about the whole list on the left, the arrows on the right; none when both are empty.
  const foot = (left, nav, id) => (left || nav ? el('div', { className: 'pfoot', id }, el('div', { className: 'pfoot-l' }, left), nav) : null);
  // How many rows fit in each list's box now; true when that changed (so it's drawn again). A plain row sets the
  // size; a taller one (an open key field, a note under the row) takes its extra room off the page.
  function fit() {
    let changed = false;
    for (const box of document.querySelectorAll(`#pane-${tab} .pagebox`)) {
      const rows = [...box.querySelectorAll('.list > li')].filter((r) => r.offsetHeight > 0); // not one being removed (hidden)
      if (!rows.length || !box.clientHeight) continue;
      const open = (r) => r.classList.contains('open');
      const shut = rows.filter((r) => !open(r));
      const unit = Math.min(...(shut.length ? shut : rows).map((r) => r.offsetHeight));
      const over = (list) => list.reduce((n, r) => n + Math.max(0, r.offsetHeight - unit), 0);
      // Regression: a taller row on one page (Ollama's note) made that page smaller, which moved every page and showed
      // rows twice. For the same box, the size without open rows only ever shrinks, so the pages hold still.
      const k = box.dataset.pager, h = box.clientHeight, seen = ui.base[k];
      let base = Math.floor((h - over(shut)) / unit);
      if (seen?.h === h && seen.unit === unit) base = Math.min(base, seen.n);
      ui.base[k] = { h, unit, n: base };
      const per = Math.max(3, base - Math.ceil(over(rows.filter(open)) / unit));
      if (per !== ui.per[box.dataset.pager]) { ui.per[box.dataset.pager] = per; changed = true; }
    }
    return changed;
  }

  // ---------------------------------------------------------------- Memory
  // Two tabs, What I remember and Commitments, each a page at a time; Get to know me at the end of the tab row.
  function memory() {
    const on = ui.mtab === 'commits' ? 'commits' : 'facts';
    return [
      el('div', { className: 'mhead' },
        tabRow('Mémoire', 'mem-panel', [['facts', 'Ce dont je me souviens'], ['commits', 'Engagements']], on, (id) => { ui.mtab = id; }),
        link('Fais ma connaissance', () => act('intro', true), { k: 'intro', disabled: state.intro })),
      ...(on === 'commits' ? commitList() : factList()),
    ];
  }
  // ---------------------------------------------------------------- Abilities
  // What I can do beyond talking, a tab each: skills I know, apps I'm connected to, and what I do on my own.
  const ABILITY_TABS = [['skills', 'Compétences'], ['connections', 'Connexions'], ['routines', 'Routines']];
  function abilitiesPage() {
    const t = pageTab('abilities', ABILITY_TABS);
    const head = el('div', { className: 'mhead' }, tabRow('Capacités', 'ab-panel', ABILITY_TABS, t, (id) => { ui.tabs.abilities = id; }));
    const { body, foot: end } = t === 'connections' ? connectionsTab() : t === 'routines' ? routinesTab() : skillList();
    return [head, tabPanel('ab-panel', t, ...body), end];
  }
  // How-tos I learned (by asking me to remember how, or on my own after a long task that worked). View opens the file;
  // Remove, like the other Abilities tabs (Forget is for what I remember about them).
  function skillList() {
    const k = state.skills ?? [];
    const { box, nav } = paged('skills', k, (x) => el('li', { className: 'item mem' },
      el('span', { className: 'text', dir: 'auto', title: x.description }, x.name, el('small', { textContent: x.description })),
      el('span', { className: 'row-btns' },
        link('Voir', () => act(`skill:view:${x.slug}`, true), { k: `skill:view:${x.slug}`, aria: `Voir la compétence ${x.name}` }),
        x.readonly ? null : armed('Retirer', 'Confirmer', `skill:forget:${x.slug}`, `skill:forget:${x.slug}`, `Retirer la compétence ${x.name}`))),
    { label: 'Compétences', empty: `Rien pour l’instant. Dis « retiens comment faire ça » après que j’ai fait quelque chose.` });
    return { body: [el('div', { className: 'group paged' }, box)], foot: foot(k.length ? el('p', { className: 'usage', textContent: `${k.length} compétence${k.length > 1 ? 's' : ''}` }) : null, nav) };
  }
  function factList() {
    const f = state.facts, q = ui.q.trim().toLowerCase();
    const hits = q ? f.filter((x) => x.text.toLowerCase().includes(q)) : f;
    const { box, nav } = paged('facts', hits, (x) => el('li', { className: 'item mem' },
      // Corriger : the text is a field; Enter or leaving it saves the change, Escape puts it back.
      el('input', { className: 'text mem-edit', dir: 'auto', value: x.text, title: x.text, maxLength: 240, spellcheck: false, 'aria-label': `Corriger le souvenir : ${x.text}`,
        on: { change: (e) => { const v = e.target.value.trim(); if (v && v !== x.text) act(`factedit:${x.id}:${v}`); else e.target.value = x.text; },
          keydown: (e) => { if (e.key === 'Enter') e.target.blur(); else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.target.value = x.text; e.target.blur(); } } } }),
      el('span', { className: 'row-btns icons' }, iconArmed('x', 'Oublier', `forget:${x.id}`, `forget:${x.id}`, `Oublier : ${x.text}`))), { label: 'Ce dont je me souviens', empty: q ? `Aucun résultat pour « ${ui.q.trim()} ».` : EMPTY, id: 'facts-box' });
    // Search once there's more than a page: it looks through all of them, and the pages follow the matches.
    const search = f.length > (ui.per.facts ?? 8) || q ? el('div', { className: 'find' }, el('span', { className: 'px field' },
      el('input', { type: 'search', id: 'find-facts', value: ui.q, placeholder: `Rechercher dans ${f.length} souvenir${f.length > 1 ? 's' : ''}`, 'aria-label': 'Rechercher dans mes souvenirs', autocomplete: 'off', spellcheck: false,
        on: { input: (e) => { ui.q = e.target.value; ui.pg.facts = 0; refreshFacts(); }, keydown: (e) => { if (e.key === 'Escape' && ui.q) { e.preventDefault(); e.stopPropagation(); e.target.value = ui.q = ''; refreshFacts(); } } } }))) : null;
    const add = el('div', { className: 'find' }, el('span', { className: 'px field' },
      el('input', { type: 'text', id: 'add-fact', placeholder: 'Ajouter un souvenir (Entrée pour enregistrer)', 'aria-label': 'Ajouter un souvenir', maxLength: 240, autocomplete: 'off',
        on: { keydown: (e) => { const v = e.target.value.trim(); if (e.key === 'Enter' && v) { act(`factadd:${v}`); e.target.value = ''; } } } })));
    return [
      el('div', { className: 'group paged', role: 'tabpanel', id: 'mem-panel', 'aria-labelledby': 'tab-facts' }, add, search, box),
      foot(f.length ? armed('Tout oublier', `Oublier les ${f.length}`, 'forget-all', 'forgetall:yes', `Oublier les ${f.length} choses dont je me souviens`) : null, nav, 'facts-foot'),
    ];
  }
  // Searching redraws just the list and its footer, so the search field keeps its focus and caret.
  function refreshFacts() {
    const [panel, ft] = factList(), box = $('facts-box');
    if (!box) return render();
    box.replaceWith(panel.querySelector('#facts-box'));
    const old = $('facts-foot');
    if (old && ft) old.replaceWith(ft); else if (old) old.remove(); else if (ft) $('mem-panel').after(ft);
    if (fit()) refreshFacts();
  }
  function commitList() {
    const { box, nav } = paged('commits', state.commitments, (x) => el('li', { className: 'item mem' },
      el('span', { className: 'text', dir: 'auto', title: x.text }, x.text, x.when ? el('small', { className: x.overdue ? 'late' : '', textContent: x.overdue ? `En retard · ${x.when}` : x.when }) : null),
      el('span', { className: 'row-btns icons' },
        iconArmed('tick', 'Fait', `done:${x.id}`, `done:${x.id}`, `Fait : ${x.text}`),
        iconArmed('x', 'Abandonner', `drop:${x.id}`, `drop:${x.id}`, `Abandonner : ${x.text}`))), { label: 'Engagements' });
    const n = state.commitments.length;
    return [el('div', { className: 'group paged', role: 'tabpanel', id: 'mem-panel', 'aria-labelledby': 'tab-commits' }, box), foot(n ? el('p', { className: 'usage', textContent: `${n} en cours` }) : null, nav)];
  }
  // A page arrow: the search field (if it has focus) is kept by redrawing only the list.
  const refresh = (focusKey) => (tab === 'memory' && ui.mtab === 'facts' && document.activeElement?.id === 'find-facts' ? refreshFacts() : render(focusKey));

  // ---------------------------------------------------------------- Settings
  // A masked key field that opens in place. id: a provider, or a voice service ('fish', 'gemini'). kinds: the kinds of key it takes
  // (Kimi and Xiaomi: a plan key or a pay-per-token key), picked above the field; onsave gets the kind's id.
  function keyForm(id, label, onsave, kinds = null) {
    const kind = kinds?.find((x) => x.id === ui.kind[id]) ?? kinds?.[0];
    const name = kind?.label ?? label;
    const input = el('input', { type: 'password', id: `key-${id}`, autocomplete: 'off', spellcheck: false, placeholder: `Clé ${name}`, 'aria-label': `Clé API ${name}`, maxLength: 1000 });
    const save = () => { const v = input.value.trim(); if (!v) return input.focus(); onsave(v, kind?.id); input.value = ''; closeKey(); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); else if (e.key === 'Escape') { e.stopPropagation(); closeKey(); } });
    const row = el('div', { className: 'keyform', hidden: ui.key !== id, 'data-anim': `key-${id}` }, el('span', { className: 'px field' }, input), btn('Enregistrer', save, { k: `save:${id}` }));
    if (!kinds) return row;
    row.hidden = false; delete row.dataset.anim;
    return el('div', { className: 'keykinds', hidden: ui.key !== id, 'data-anim': `key-${id}` },
      picks(`Type de clé ${label}`, kinds.map((x) => [x.id, x.label]), kind.id, (v) => { ui.kind[id] = v; render(`kind-${id}:${v}`); }, `kind-${id}`,
        Object.fromEntries(kinds.map((x) => [x.id, x.billing]))),
      row);
  }

  const signIn = (p) => link('Se connecter', () => act(`login:${p.id}`), { k: `login:${p.id}`, aria: `Se connecter à ${p.label}`, disabled: !!state.loggingIn });
  const connect = (s) => link('Connecter', () => act(`local:connect:${s.id}`), { k: `local:connect:${s.id}`, aria: `Connecter ${s.label}` });
  const addKey = (p) => link(ui.key === p.id ? 'Annuler' : 'Ajouter une clé', () => toggleKey(p.id), { k: `addkey:${p.id}`, aria: `Ajouter une clé API ${p.label}` });

  // A connected account's key: replace it (saving under the same kind overwrites it), or add one next to a sign-in.
  const changeKey = (p) => link(ui.key === p.id ? 'Annuler' : p.keySaved ? 'Changer la clé' : 'Ajouter une clé', () => toggleKey(p.id),
    { k: `addkey:${p.id}`, aria: `${p.keySaved ? 'Changer la' : 'Ajouter une'} clé API ${p.label}` });

  // Settings, one page per concern.
  const SIZE_TIPS = { default: 'Ma taille normale.', small: 'Moitié de ma taille, pour prendre moins de place sur ton écran.', cursor: 'Je deviens une petite flèche, comme ton curseur.' };
  // The runnable models, one optgroup per signed-in provider, values 'provider:modelId'; `current` is the selected one ('' for none).
  const modelOptgroups = (current) => state.providers.filter((p) => p.on).map((p) => el('optgroup', { label: p.label },
    p.models.map((m) => el('option', { value: `${p.id}:${m.id}`, textContent: m.name, selected: `${p.id}:${m.id}` === current }))));
  // The model a 'provider:modelId' names (undefined when it isn't listed), and its display name (the raw id when it isn't).
  const findModel = (v) => {
    const i = v.indexOf(':');
    return i < 0 ? undefined : state.providers.find((p) => p.id === v.slice(0, i))?.models.find((x) => x.id === v.slice(i + 1));
  };
  const modelName = (v) => findModel(v)?.name ?? v;
  // A model select with a first option `first` (value ''), for the value `current`; onpick gets the select element.
  const modelSelect = (aria, k, current, first, onpick) => el('span', { className: 'px field select' },
    el('select', { 'aria-label': aria, 'data-k': k, on: { change: (e) => onpick(e.target) } },
      el('option', { value: '', textContent: first, selected: !current }),
      modelOptgroups(current)));
  // Effort: how hard a model thinks before it answers. A model's `levels` are the thinking levels it supports (none: it
  // can't think). The stops are Off, then those levels; the automatic value ('') starts at the app default, 'low'.
  const EFFORT_NAMES = { off: 'Aucun', low: 'Faible', medium: 'Moyen', high: 'Élevé', xhigh: 'Extra', max: 'Max', ultra: 'Ultra' };
  const EFFORT_HINT = 'Plus c’est élevé, plus c’est malin, mais plus c’est lent.';
  const effortStops = (m) => (m?.levels?.length ? ['off', ...m.levels.filter((x) => x !== 'off')] : null);
  // Where a slider starts: the slot's level when its model has it, else low, else the model's lowest level.
  const effortStart = (stops, v) => stops.indexOf(stops.includes(v) ? v : stops.includes('low') ? 'low' : stops[1]);
  // Max and Ultra can take a minute before the first word (GPT-6.2 Sol on Max: 37-52 s), so the hint says so.
  const effortNote = (level) => (level === 'max' || level === 'ultra' ? 'Bien plus lent : une réponse peut prendre une minute.' : EFFORT_HINT);
  const effortHint = () => el('p', { className: 'why wrap effort-hint', textContent: EFFORT_HINT });
  // The Effort slider for a slot ('default', a job kind, 'backup1' or 'backup2') running `value` ('provider:modelId').
  // Nothing when no model is chosen; a note when the model can't think. hint: show the explanation under it.
  function effortRow(slot, value, hint = false) {
    const m = findModel(value);
    if (!m) return null;
    const stops = effortStops(m);
    if (!stops) return el('p', { className: 'effort-none', textContent: 'Ce modèle ne réfléchit pas.' });
    const ticks = el('div', { className: 'effort-ticks', 'aria-hidden': 'true' }, stops.map((s, i) => { const t = el('span', { textContent: EFFORT_NAMES[s] ?? s }); t.style.setProperty('--i', i); return t; }));
    ticks.style.setProperty('--n', stops.length);
    // Moving the thumb (input) highlights its stop; letting go (change) sends it.
    const hintEl = hint ? effortHint() : null;
    const show = (i) => {
      if (hintEl) hintEl.textContent = effortNote(stops[i]);
      range.style.setProperty('--p', i / (stops.length - 1));
      range.setAttribute('aria-valuetext', EFFORT_NAMES[stops[i]] ?? stops[i]);
      [...ticks.children].forEach((t, j) => t.classList.toggle('on', j === i));
    };
    const range = el('input', {
      type: 'range', className: 'effort-range', min: 0, max: stops.length - 1, step: 1, value: effortStart(stops, state.efforts?.[slot] ?? ''),
      'data-k': `effort_${slot}`, 'aria-label': `Effort pour ${m.name}`,
      on: { input: (e) => show(Number(e.target.value)), change: (e) => act(`effort_${slot}:${stops[Number(e.target.value)]}`) },
    });
    show(Number(range.value));
    return el('div', { className: 'effort' }, el('p', { className: 'sub', textContent: 'Effort' }), range, ticks, hintEl);
  }
  function modelPage() {
    const on = state.providers.filter((p) => p.on);
    const model = state.model ? `${state.model.provider}:${state.model.id}` : '';
    const select = on.length ? el('span', { className: 'px field select' },
      el('select', { 'aria-label': 'Modèle', 'data-k': 'model', on: { change: (e) => act(`model:${e.target.value}`) } },
        model ? null : el('option', { value: '', textContent: 'Choisis un modèle', disabled: true, selected: true }),
        modelOptgroups(model))) : null;
    // The accounts, then each local server (Ollama, LM Studio, the ones added) and the Add a server row.
    const servers = state.localServers ?? [];
    if (ui.addSent != null && servers.length > ui.addSent) { ui.addSent = null; ui.add = { label: '', url: '', key: '', images: false }; if (ui.key === ADD) ui.key = null; }
    // Only what's connected is listed (a small table: name, type, status, its buttons); the rest is picked from the
    // two menus above it, a sign-in or a key, like the model menu.
    const accounts = [...state.providers.filter((p) => p.id !== 'local' && p.on), ...servers.filter((x) => x.on || x.custom).map((x) => ({ ...x, server: true }))];
    const kindOf = (p) => (p.server ? 'Serveur local' : p.signedIn && !p.keySaved ? 'Compte' : 'Clé API');
    const { box, nav } = paged('accounts', accounts, (p) => (p.server ? serverRow(p, kindOf(p)) : el('li', { className: `acct${ui.key === p.id ? ' open' : ''}` },
      el('div', { className: 'setting' },
        el('span', { className: 'acct-name' }, p.label, el('span', { className: 'led on', role: 'img', 'aria-label': 'Connecté', 'data-tip': 'Connecté' }), el('small', { className: 'acct-kind', textContent: kindOf(p) })),
        el('span', { className: 'row-btns' },
          p.key ? changeKey(p) : null,
          ui.key === p.id ? null : armed(p.signedIn && !p.keySaved ? 'Se déconnecter' : 'Retirer', 'Confirmer', `signout:${p.id}`, `signout:${p.id}`, `Retirer ${p.label} de Jarvis`))),
      p.key ? keyForm(p.id, p.label, (key, kind) => send({ type: 'panel_key', provider: p.id, kind, key }), p.kinds) : null)),
    { label: 'Comptes connectés', empty: 'Rien de connecté pour l’instant. Choisis un compte ou ajoute une clé ci-dessus.', pin: accounts.findIndex((p) => p.id === ui.key) });
    const pickers = accountPickers(servers);
    // Tabs, so each part fits the window: the model you talk to, hybrid models, subagents, backups and the accounts. The
    // middle three need a signed-in account; with none, the page opens on Accounts.
    const hybrid = hybridGroup(), crew = subagentGroup(), backups = fallbackGroup();
    const tabs = [['default', 'Par défaut'], hybrid ? ['hybrid', 'Hybride'] : null, crew ? ['crew', 'Sous-agents'] : null, backups ? ['backups', 'Secours'] : null, ['accounts', 'Comptes']].filter(Boolean);
    const t = pageTab('model', tabs, on.length ? 'default' : 'accounts');
    const head = el('div', { className: 'mhead' }, tabRow('Modèle', 'model-panel', tabs, t, (id) => { ui.tabs.model = id; }));
    if (t === 'accounts') return [head, tabPanel('model-panel', t, pickers, el('div', { className: 'group paged' }, el('div', { className: 'ghead' }, el('h2', { textContent: 'Connectés' })), box)), foot(null, nav)];
    return [head, tabPanel('model-panel', t, ...(t === 'hybrid' ? [hybrid] : t === 'crew' ? [crew] : t === 'backups' ? [backups] : [group(null, 'Quelle IA te répond.', null,
      select ?? el('p', { className: 'empty', textContent: 'Connecte-toi d’abord dans l’onglet Comptes.' }),
      effortRow('default', model, true),
      toggle('Mode léger', 'Pour les petits modèles ou les modèles locaux. Moins de fonctions.', state.lite, () => act('lite'), 'lite'))]))];
  }
  // Hybrid models: a fast default for chatting, and the jobs that switch to a model picked here, then back. Shown once
  // an account is signed in. Each job's value is '' (the default model) or 'provider:modelId'.
  function hybridGroup() {
    const h = state.hybrid;
    if (!h || !state.providers.some((p) => p.on)) return null;
    // The master switch: off leaves only the title, description and switch; on shows the job rows as well.
    const on = !!h.on;
    return el('div', { className: 'group' },
      el('div', { className: 'ghead' }, el('p', { className: 'wrap', textContent: 'Un modèle différent pour chaque type de tâche.' }),
        on && h.active ? el('p', { className: 'why', role: 'status', textContent: `J’utilise ${modelName(h.active)} pour cette tâche` }) : null),
      toggle('Utiliser des modèles hybrides', 'Ou nomme-en un : « utilise Opus pour ça ».', on, () => act('hybrid'), 'hybrid'),
      on ? el('div', { className: 'setting' },
        el('span', { id: 'lbl-heavyall' }, 'Régler toutes les tâches sur'),
        modelSelect('Régler toutes les tâches sur', 'heavyall', '', 'Choisir…', (sel) => { if (sel.value) { act(`heavyall:${sel.value}`); sel.value = ''; } })) : null,
      on ? h.jobs.map((j) => el('div', { className: 'slot' },
        el('div', { className: 'setting' },
          el('span', { id: `lbl-heavy-${j.kind}` }, j.label),
          modelSelect(`Modèle : ${j.label}`, `heavy_${j.kind}`, j.value, 'Modèle par défaut', (sel) => act(`heavy_${j.kind}:${sel.value}`))),
        j.value ? effortRow(j.kind, j.value) : null)) : null);
  }
  // If a limit is reached: up to two backup models, tried in order when a model hits its limit. Shown once an account
  // is signed in. state.fallbacks.slots are the first and second backup ('' or 'provider:modelId').
  function fallbackGroup() {
    const f = state.fallbacks;
    if (!f || !state.providers.some((p) => p.on)) return null;
    // The master switch: off leaves only the title, description and switch; on shows the backups and their status.
    const on = !!f.on;
    const slots = f.slots ?? ['', ''];
    const limits = (f.limited ?? []).map((x) => el('p', { className: 'why', role: 'status', textContent: x.until
      ? `${x.label} a atteint sa limite jusqu’à ${new Date(x.until).toLocaleTimeString('fr-FR', { hour: 'numeric', minute: '2-digit' })}`
      : `${x.label} a atteint sa limite ; je réessaierai bientôt` }));
    const chain = state.model && slots.some(Boolean) ? `Ordre : ${[state.model.name, ...slots.filter(Boolean).map(modelName)].join(' → ')}` : null;
    const row = (i, label) => el('div', { className: 'slot' },
      el('div', { className: 'setting' },
        el('span', { id: `lbl-fallback-${i}` }, label),
        modelSelect(label, `fallback_${i}`, slots[i - 1] ?? '', 'Aucun', (sel) => act(`fallback_${i}:${sel.value}`))),
      slots[i - 1] ? effortRow(`backup${i}`, slots[i - 1]) : null);
    return el('div', { className: 'group' },
      el('div', { className: 'ghead' }, el('p', { className: 'wrap', textContent: 'Jusqu’à deux, essayés dans l’ordre.' }),
        on ? limits : null,
        on && f.using ? el('p', { className: 'why', role: 'status', textContent: `J’utilise ${modelName(f.using)} pour l’instant` }) : null),
      toggle('Utiliser des modèles de secours', 'Bascule quand un modèle atteint sa limite.', on, () => act('backups'), 'backups'),
      on ? row(1, 'Premier modèle de secours') : null,
      on ? row(2, 'Deuxième modèle de secours') : null,
      on && chain ? el('p', { className: 'why wrap', textContent: chain }) : null);
  }
  // Subagents: specialists the chat hands background work to. Each runs on the model picked here; one with no model
  // follows the model hybrid models set for its kind of job (when those are on), else it is not on the crew.
  // The Codex (headless) engine for a subagent: its models, or one disabled option that says why it can't run here.
  const codexOptgroup = (cx, current) => el('optgroup', { label: 'Codex (sans interface)' }, cx?.ok
    ? cx.models.map((m) => el('option', { value: `codex:${m.id}`, textContent: `${m.name} (Codex)`, selected: `codex:${m.id}` === current }))
    : [el('option', { value: '', disabled: true, textContent: `Codex indisponible : ${cx?.reason ?? 'pas encore vérifié.'}` })]);
  // A subagent's engine and model in one pick: a signed-in provider's model (API or Claude Code), or Codex.
  const crewSelect = (c, first, cx) => {
    const sel = modelSelect(`Moteur et modèle : ${c.label}`, `crew_${c.id}`, c.value, first, (x) => act(`crew_${c.id}:${x.value}`));
    sel.querySelector('select').append(codexOptgroup(cx, c.value));
    return sel;
  };
  function subagentGroup() {
    const sa = state.subagents;
    if (!sa || (!state.providers.some((p) => p.on) && !sa.codex?.ok)) return null;
    const on = !!sa.on, hybridOn = !!(state.hybrid && state.hybrid.on);
    return el('div', { className: 'group' },
      el('div', { className: 'ghead' }, el('p', { className: 'wrap', textContent: 'Des spécialistes à qui je confie le travail de fond.' })),
      toggle('Utiliser des sous-agents', 'Jusqu’à trois à la fois. Ils me font leur rapport.', on, () => act('subagents'), 'subagents'),
      on ? el('div', { className: 'setting' },
        el('span', { id: 'lbl-delegate' }, 'Déléguer'),
        picks('Déléguer', [['ask', 'Quand tu me le demandes'], ['auto', 'Aussi de ma propre initiative']], sa.delegate ?? 'ask', (x) => act(`delegate_${x}`), 'delegate')) : null,
      on ? el('p', { className: 'why wrap', textContent: sa.delegate === 'auto' ? 'Je délègue aussi moi-même les longues tâches.' : 'Seulement quand tu demandes un agent.' }) : null,
      on ? sa.crew.map((c) => el('div', { className: 'slot' },
        el('div', { className: 'setting' },
          el('span', { id: `lbl-crew-${c.id}` }, c.label, el('small', { className: 'wrap', textContent: c.via === 'hybrid' ? `${c.hint} Utilise ${modelName(c.uses)}.` : c.hint })),
          crewSelect(c, hybridOn ? 'Suivre l’hybride' : 'Désactivé', sa.codex)),
        c.value ? effortRow(`sub_${c.id}`, c.value) : null)) : null);
  }
  // The two menus of the Accounts tab: sign in to an account (or connect a local server), or add an API key. Picking a
  // sign-in starts it at once; picking a key provider opens its key field (and its kinds) right under the menu.
  function accountPickers(servers) {
    const off = state.providers.filter((p) => p.id !== 'local' && !p.on);
    const oauth = off.filter((p) => p.method === 'oauth'), keyed = off.filter((p) => p.method === 'key' || p.key);
    const idle = servers.filter((x) => !x.on && !x.custom);
    const menu = (aria, k, first, groups, onpick) => el('span', { className: 'px field select' },
      el('select', { 'aria-label': aria, 'data-k': k, disabled: !!state.loggingIn, on: { change: (e) => { const v = e.target.value; if (v) onpick(v); } } },
        el('option', { value: '', textContent: first, selected: true }),
        groups.filter(([, list]) => list.length).map(([label, list]) => el('optgroup', { label }, list.map(([v, text]) => el('option', { value: v, textContent: text }))))));
    const keyOpen = keyed.find((p) => p.id === ui.key);
    return el('div', { className: 'group' },
      el('div', { className: 'ghead' }, el('p', { textContent: 'Connecte-toi pour utiliser leurs modèles.' })),
      el('div', { className: 'setting' }, el('span', {}, 'Compte', el('small', { textContent: state.loggingIn ? `Connexion à ${state.providers.find((p) => p.id === state.loggingIn)?.label ?? ''}…` : 'Ton abonnement, sans clé' })),
        menu('Se connecter avec un compte', 'pick-account', 'Choisir un compte…', [['Comptes', oauth.map((p) => [`login:${p.id}`, p.label])], ['Sur cet ordinateur', [...idle.map((x) => [`local:connect:${x.id}`, x.label]), [ADD, 'Autre serveur…']]]],
          (v) => (v === ADD ? toggleKey(ADD) : act(v)))),
      el('div', { className: 'setting' }, el('span', {}, 'Clé API', el('small', { textContent: `Gardée ${where()}` })),
        menu('Ajouter une clé API', 'pick-key', 'Choisir un fournisseur…', [['Fournisseurs', keyed.map((p) => [p.id, p.label])]], (v) => { ui.key = null; toggleKey(v); })),
      keyOpen ? keyForm(keyOpen.id, keyOpen.label, (key, kind) => send({ type: 'panel_key', provider: keyOpen.id, kind, key }), keyOpen.kinds) : null,
      ui.key === ADD ? el('ul', { className: 'list' }, addServerRow()) : null);
  }
  // A local server: connected (a lit dot) or not, its address if it was added, and why its models aren't in the
  // Model menu (not running, or none can see images). Ollama and LM Studio disconnect; added ones are removed.
  function serverRow(x, kind = null) {
    const remove = armed(x.custom ? 'Retirer' : 'Déconnecter', 'Confirmer', `local:remove:${x.id}`, `local:remove:${x.id}`, `${x.custom ? 'Retirer' : 'Déconnecter'} ${x.label}`);
    return el('li', { className: 'acct' },
      el('div', { className: 'setting' },
        // An added server's address is in its name's tooltip, so every row stays one line.
        el('span', { className: 'acct-name' }, el('span', { className: 'acct-label', 'data-tip': x.baseUrl ?? null, tabIndex: x.baseUrl ? 0 : null, 'aria-describedby': x.baseUrl ? `addr-${x.id}` : null }, x.label, x.baseUrl ? el('span', { className: 'sr-only', id: `addr-${x.id}`, textContent: x.baseUrl }) : null),
          x.on ? el('span', { className: 'led on', role: 'img', 'aria-label': 'Connecté', 'data-tip': 'Connecté' }) : null, kind ? el('small', { className: 'acct-kind', textContent: kind }) : null),
        el('span', { className: 'row-btns' }, x.on ? remove : x.custom ? el('span', { className: 'links' }, connect(x), remove) : connect(x))),
      x.note ? el('p', { className: 'empty note', textContent: x.note }) : null);
  }
  // Any other OpenAI-compatible server (llama.cpp, vLLM, oMLX…): a name, its address, a key if it needs one, and
  // whether its models can see images (most servers don't say). Saved once it answers; the sidecar says if it didn't.
  const ADD = 'local-add';
  function addServerRow() {
    const a = ui.add, open = ui.key === ADD;
    const field = (id, prop, label, o = {}) => el('span', { className: 'px field' }, el('input', {
      id, value: a[prop], 'aria-label': label, placeholder: o.placeholder ?? label, type: o.type ?? 'text', autocomplete: 'off', spellcheck: false, maxLength: o.max ?? 200,
      on: { input: (e) => { a[prop] = e.target.value; }, keydown: (e) => { if (e.key === 'Enter') save(); else if (e.key === 'Escape') { e.stopPropagation(); closeKey(); } } } }));
    const save = () => {
      const label = a.label.trim(), url = a.url.trim();
      if (!label) return $(`${ADD}-name`)?.focus() ?? $(`key-${ADD}`)?.focus();
      if (!url) return $(`${ADD}-url`)?.focus();
      ui.addSent = (state.localServers ?? []).length;
      send({ type: 'panel_local_add', label, baseUrl: url, key: a.key.trim(), images: a.images });
    };
    return el('li', { className: `acct${open ? ' open' : ''}` },
      el('div', { className: 'setting' },
        el('span', { className: 'acct-label', 'data-tip': 'llama.cpp, vLLM, oMLX ou tout serveur compatible OpenAI.' }, 'Autre serveur'),
        el('span', { className: 'row-btns' }, link(open ? 'Annuler' : 'Ajouter un serveur', () => toggleKey(ADD), { k: `addkey:${ADD}`, aria: open ? 'Annuler l’ajout d’un serveur' : 'Ajouter un serveur' }))),
      open ? el('div', { className: 'addserver', 'data-anim': `key-${ADD}` },
        el('div', { className: 'keyform' }, field(`key-${ADD}`, 'label', 'Nom du serveur', { placeholder: 'Nom', max: 40 }), field(`${ADD}-url`, 'url', 'Adresse du serveur', { placeholder: 'http://127.0.0.1:8080', max: 500 })),
        el('div', { className: 'keyform' }, field(`${ADD}-key`, 'key', 'Clé API (facultative)', { type: 'password', max: 1000 }), btn('Enregistrer', save, { k: `save:${ADD}` })),
        toggle('Ses modèles voient les images', 'La plupart des serveurs ne le disent pas, alors dis-le-moi.', a.images, () => { a.images = !a.images; render(`img:${ADD}`); }, `img:${ADD}`)) : null);
  }
  function appearancePage() {
    const tabs = [['look', 'Style'], ['size', 'Taille']], t = pageTab('appearance', tabs);
    const head = el('div', { className: 'mhead' }, tabRow('Apparence', 'look-panel', tabs, t, (id) => { ui.tabs.appearance = id; }));
    return [head, tabPanel('look-panel', t, t === 'look'
      ? group(null, 'Chaque style a son propre nom et sa propre voix.', null, lookTiles())
      : group(null, 'Ma taille sur ton écran.', null, picks('Taille', state.sizes, state.size, (x) => act(`size:${x}`), 'size', SIZE_TIPS)))];
  }
  // The looks as live tiles: each one's character, playing, at the size picked below. Kept between renders (a state update mustn't restart
  // them); hovering or focusing one makes it wave; picking it makes it cheer.
  const tiles = new Map();
  function lookTiles() {
    const g = tiles.get('_group') ?? el('div', { className: 'looks', role: 'radiogroup', 'aria-label': 'Style' });
    tiles.set('_group', g);
    g.replaceChildren(...state.looks.map(([id, name]) => {
      let t = tiles.get(id);
      if (!t) {
        const cv = el('canvas', { 'aria-hidden': 'true' });
        const b = el('button', { className: 'px looktile', type: 'button', role: 'radio', 'data-k': `look:${id}` }, cv, el('span', { className: 'name', textContent: name }));
        const r = liveJarvis(cv, 104, 76, { look: id, y: 0.55, form: state.size });
        t = { b, r, waved: 0 };
        const wave = () => { if (r && Date.now() - t.waved > 3500) { t.waved = Date.now(); r.act('wave'); } };
        b.addEventListener('pointerenter', wave);
        b.addEventListener('focus', () => b.matches(':focus-visible') && wave());
        b.addEventListener('click', () => { if (state.look !== id) { r?.act('hype'); act(`look:${id}`); } });
        tiles.set(id, t);
        r?.appear('crt');
      }
      t.r?.setForm(state.size);
      const on = state.look === id;
      t.b.setAttribute('aria-checked', String(on)); t.b.tabIndex = on ? 0 : -1;
      t.b.dataset.tip = on ? `Je suis ${name} maintenant.` : `Passe-moi sur ${name}, avec la voix de ${name}.`;
      return t.b;
    }));
    return g;
  }
  // VoiceStudio on this computer: whether it's ready (or exactly why not), its engine, the voice, and Check again.
  function studioRows() {
    const vs = state.studio ?? { checking: true };
    const status = vs.checking ? 'Vérification de VoiceStudio…' : vs.ok ? `Connecté${vs.engine ? ` · ${vs.engine}` : ''}` : vs.message || 'VoiceStudio n’est pas disponible.';
    const voices = vs.voices ?? [];
    return [
      el('div', { className: 'setting' },
        el('span', {}, 'VoiceStudio', el('small', { className: vs.ok || vs.checking ? '' : 'bad', textContent: status, role: vs.ok || vs.checking ? null : 'alert' })),
        el('span', { className: 'row-btns' }, link('Revérifier', () => act('voicestudio_check'), { k: 'voicestudio_check', aria: 'Revérifier VoiceStudio' }))),
      vs.ok ? el('div', { className: 'reveal', 'data-anim': 'studio-voice' },
        el('p', { className: 'sub', textContent: `Voix de ${state.name}` }),
        el('span', { className: 'px field select' },
          el('select', { 'aria-label': 'Voix VoiceStudio', 'data-k': 'studiovoice', on: { change: (e) => act(`studiovoice:${e.target.value}`) } },
            el('option', { value: 'default', textContent: 'Moteur par défaut', selected: !vs.voice || !voices.some((x) => x.id === vs.voice) }),
            voices.map((x) => el('option', { value: x.id, textContent: x.name, selected: x.id === vs.voice })))),
        voices.length ? null : el('p', { className: 'why', textContent: 'Enregistre une voix dans VoiceStudio (clone-la ou crée-la) pour la choisir ici.' }),
      ) : null,
    ];
  }
  const TTS_NAMES = { fish: 'Fish Audio', gemini: 'Gemini', voicestudio: 'VoiceStudio' };
  // Voice, in one page: first the mode (Local: the mic is turned into text on this computer, then the voice of your
  // choice answers; Live: a Gemini Live call, which needs a Gemini key). Then what it needs, then what I say.
  // The rest (mic, language, auto-listen, voice models) waits behind Avancé.
  function voicePage() {
    const v = state.voice, live = state.voiceMode === 'live', openai = live && state.liveProvider === 'openai';
    const tts = TTS_NAMES[state.tts] ? state.tts : 'fish', T = TTS_NAMES[tts], studio = tts === 'voicestudio', hasKey = studio || !!state[`${tts}Key`];
    const shared = tts === 'gemini' && hasKey && !!state.geminiShared;
    const needs = (hint) => (v?.on ? hint : 'Nécessite le contrôle vocal activé');
    const keyRow = (id, name, why) => {
      const has = !!state[`${id}Key`], sh = has && !!state[`${id}Shared`];
      return [el('div', { className: 'setting' },
        el('span', {}, `Clé ${name}`, el('small', { textContent: sh ? 'Partagée avec la page Modèles' : has ? `Enregistrée ${where()}` : why })),
        el('span', { className: 'row-btns' },
          link(ui.key === id ? 'Annuler' : sh ? 'En utiliser une autre' : has ? 'Changer' : 'Ajouter', () => toggleKey(id), { k: `addkey:${id}`, aria: has ? `Changer la clé ${name}` : `Ajouter une clé ${name}` }),
          has && !sh && ui.key !== id ? armed('Retirer', 'Confirmer', `${id}key-remove`, `${id}key_remove`, `Retirer la clé ${name}`) : null)),
      keyForm(id, name, (key) => send({ type: `panel_${id}key`, key }))];
    };
    // 1. The mode.
    const mode = group('1. Mode', live ? `Un appel en mains libres avec ${openai ? 'OpenAI Realtime' : 'Gemini Live'} : coupe-moi la parole quand tu veux.` : 'J’écoute sur cet ordinateur, je réfléchis avec ton IA, puis je parle.', null,
      picks('Voice mode', [['classic', 'Local'], ...(state.liveOk === false ? [] : [['live', 'Live']])], state.voiceMode ?? 'classic', (x) => act(`voicemode_${x}`), 'voicemode',
        { classic: 'La reconnaissance vocale tourne sur ton ordinateur. Rien à payer pour écouter.', live: 'Un appel en direct avec OpenAI ou Gemini : très rapide, mais il faut une clé, et c’est payant selon ton usage.' }),
      // Where Live can't run it isn't offered; one picked on another computer says why it's Local.
      state.liveOk === false ? el('p', { className: 'why wrap', textContent: state.liveWhy ? state.liveWhy : state.liveSaved ? 'Tu as choisi Live, mais il ne marche que sur Mac et Windows pour le moment. J’utilise le mode Local.' : 'Live, l’appel en mains libres, ne marche que sur Mac et Windows pour le moment.' }) : null);
    // 2. What the mode needs: Live, its key; Local, the speech model to download and staying in the background.
    const dl = v?.download;
    const setup = live
      ? group('2. Fournisseur et clé', openai ? 'OpenAI Realtime utilise ta clé API OpenAI (facturée par OpenAI).' : 'Gemini Live utilise ta clé Google AI Studio.', null,
        el('span', { className: 'px field select' },
          el('select', { 'aria-label': 'Fournisseur du mode Live', 'data-k': 'liveprovider', on: { change: (e) => act(`liveprovider:${e.target.value}`) } },
            [['gemini', 'Gemini Live'], ['openai', 'OpenAI Realtime']].map(([id, name]) => el('option', { value: id, textContent: name, selected: id === (state.liveProvider ?? 'gemini') })))),
        ...(openai ? keyRow('openai', 'OpenAI Realtime', 'Nécessaire pour OpenAI Realtime') : keyRow('gemini', 'Gemini', 'Nécessaire pour le mode Live')),
        openai ? el('div', { className: 'reveal', 'data-anim': 'realtime-model' },
          el('p', { className: 'sub', textContent: 'Modèle Realtime' }),
          el('span', { className: 'px field select' },
            el('select', { 'aria-label': 'Modèle OpenAI Realtime', 'data-k': 'realtimemodel', on: { change: (e) => act(`realtimemodel:${e.target.value}`) } },
              (state.realtimeModels ?? []).map((id) => el('option', { value: id, textContent: id, selected: id === state.realtimeModel }))))) : null)
      : !v ? group('2. Écoute', 'La saisie vocale n’est pas disponible sur cet ordinateur.', null)
      : group('2. Sur cet ordinateur', dl?.why ? 'La reconnaissance vocale ne peut pas tourner ici.' : dl ? `À télécharger : le modèle de reconnaissance vocale (${dl.size}). Une seule fois.` : 'Le modèle de reconnaissance vocale est prêt.', null,
        toggle('Contrôle vocal', dl
          ? (dl.why ? dl.why : dl.status === 'downloading' ? `Téléchargement… ${dl.pct} %` : dl.status === 'error' ? 'Le téléchargement a échoué' : `Nécessite un téléchargement de ${dl.size}`)
          : v.keys ? `Maintiens ${v.keys} pour parler` : 'Appuie sur ton raccourci pour parler', v.on, () => act('voice'), 'voice'),
        dl && !dl.why && dl.status !== 'downloading' ? el('div', { className: 'links' }, link(dl.status === 'error' ? 'Réessayer le téléchargement' : `Télécharger (${dl.size})`, () => act('voicedl'), { k: 'voicedl' })) : null,
        v.wake ? toggle('Rester à l’écoute en arrière-plan', needs(`Dis « Hey ${v.wakeName || 'Jarvis'} » pour me parler. Le micro reste allumé.`), v.wakeWord, () => act('wakeword'), 'wakeword') : null,
        null);
    // 3. What I say out loud, and with which voice.
    const say = group('3. Ce que je dis', live ? 'En Live, je réponds toujours à voix haute.' : 'M’entendre en plus de me lire.', null,
      live ? null : picks('Réponses', [['text', 'Texte seul'], ['voice', 'Voix et texte']], state.replies, (x) => {
        if (x === 'voice' && !hasKey) { ui.key = tts; render(`key-${tts}`); note(`Ajoute une clé ${T} pour m’entendre parler.`); return; }
        act(`replies:${x}`);
      }, 'replies', { text: 'Je réponds uniquement par écrit.', voice: `Je dis aussi mes réponses à voix haute${hasKey ? '' : `. Nécessite une clé ${T}`}.` }),
      !live && state.voiceProblem && !(studio && state.studio && !state.studio.ok && !state.studio.checking) ? el('p', { className: 'why wrap late', role: 'status', textContent: state.voiceProblem }) : null,
      live ? null : el('p', { className: 'sub', textContent: 'Voix' }),
      live ? null : picks('Fournisseur de voix', Object.entries(TTS_NAMES), tts, (x) => {
        if (x !== 'voicestudio' && !state[`${x}Key`]) { ui.key = x; note(`Ajoute une clé ${TTS_NAMES[x]} pour m’entendre parler.`); }
        act(`tts:${x}`);
      }, 'tts', { fish: 'Une voix par style, jouée avec émotion. Facturé sur ton compte Fish Audio.', gemini: 'Les voix de Google : choisis-en une parmi 30. Facturé sur ton compte Google AI Studio.', voicestudio: 'Gratuit et local : l’appli VoiceStudio sur cet ordinateur. Rien ne quitte ton ordinateur.' }),
      !live && studio ? el('div', { className: 'reveal', 'data-anim': 'studio' }, studioRows(),
        el('p', { className: 'sub', textContent: 'Ce que je dis à voix haute' }),
        picks('Ce que je dis à voix haute', [['short', 'Court'], ['medium', 'Moyen'], ['full', 'Tout']], state.voice?.studioSpeak ?? 'short', (x) => act(`studiospeak_${x}`), 'studiospeak',
          { short: 'Une phrase courte. La réponse complète reste en texte.', medium: 'Quelques phrases.', full: 'Toute la réponse (VoiceStudio est lent).' })) : null,
      !live && !studio ? keyRow(tts, T, 'Nécessaire pour les réponses orales') : null,
      v?.mac ? toggle('Couper le son du Mac pendant que je parle', 'Les autres sons se taisent pendant que tu parles', v.mute, () => act('mutetalk'), 'mutetalk') : null);
    // Avancé: everything else, closed by default.
    const adv = !!ui.adv;
    const more = adv ? el('div', { className: 'reveal', 'data-anim': 'voice-adv' },
      v ? micPicker(v) : null,
      v?.mac && v.on ? speakPicker(v) : null,
      tts === 'gemini' && hasKey && state.geminiVoices?.length ? el('div', { className: 'reveal' },
        el('p', { className: 'sub', textContent: `Voix de ${state.name}` }),
        el('span', { className: 'px field select' },
          el('select', { 'aria-label': 'Voix Gemini', 'data-k': 'geminivoice', on: { change: (e) => act(`geminivoice:${e.target.value}`) } },
            state.geminiVoices.map((g) => el('option', { value: g.id, textContent: `${g.id} · ${g.style}`, selected: g.id === state.geminiVoice }))))) : null,
      tts === 'gemini' && hasKey && state.geminiModels?.length ? el('div', { className: 'reveal' },
        el('p', { className: 'sub', textContent: 'Modèle vocal' }),
        picks('Modèle vocal', state.geminiModels.map((c) => [c.id, c.name]), state.geminiModel, (x) => act(`geminimodel:${x}`), 'geminimodel',
          Object.fromEntries(state.geminiModels.map((c) => [c.id, `${GEMINI_WHY_LONG[c.id] ?? ''} ${geminiPrice(c)}`.trim()]))),
        el('p', { className: 'why', textContent: GEMINI_WHY[state.geminiModel] ?? '' })) : null,
      tts === 'fish' && state.replies === 'voice' && state.fishModels?.length ? el('div', { className: 'reveal' },
        el('p', { className: 'sub', textContent: 'Modèle vocal' }),
        picks('Modèle vocal', state.fishModels.map((c) => [c.id, c.name]), state.fishModel, (x) => act(`fishmodel:${x}`), 'fishmodel',
          Object.fromEntries(state.fishModels.map((c) => [c.id, `${WHY_LONG[c.id] ?? ''} ${price(c)}`.trim()]))),
        el('p', { className: `why${state.fishFree ? ' late' : ''}`, textContent: state.fishFree ? 'Plus de crédit, donc c’est sur l’offre gratuite de Fish' : WHY[state.fishModel] ?? '' })) : null,
      v ? toggle('Écoute auto', needs(v.listenEvery ? 'Le micro s’ouvre après chaque réponse parlée.' : 'Le micro s’ouvre quand je te pose une question.'), v.autoListen, () => act('autolisten'), 'autolisten') : null,
      v?.autoListen && v.listenChoices ? el('div', { className: 'reveal', 'data-anim': 'listen-more' },
        toggle('Après chaque réponse', needs('Pas seulement les questions, pour que tu puisses continuer à parler.'), v.listenEvery, () => act('listenevery'), 'listenevery'),
        el('p', { className: 'sub', textContent: 'Le micro t’attend' }),
        picks('Le micro t’attend', v.listenChoices.map((s) => [String(s), `${s} s`]), String(v.listenSecs), (x) => act(`listensecs:${x}`), 'listensecs')) : null,
      v ? toggle('Écouter après les rappels', needs('Le micro s’ouvre après un rappel, pour que tu puisses dire « reporte de 10 minutes ».'), v.snoozeListen, () => act('snoozelisten'), 'snoozelisten') : null,
      v?.wake ? el('div', { className: 'setting' }, el('span', {}, 'Nom du mot d’activation', el('small', { textContent: `Hey ${v.wakeName || 'Jarvis'}` })),
        link('Changer', () => act('wakename'), { k: 'wakename', aria: 'Changer le nom du mot d’activation' })) : null) : null;
    return [mode, setup, say,
      el('div', { className: 'group' }, link(adv ? 'Masquer les réglages avancés' : 'Avancé', () => { ui.adv = !adv; render('voice-adv'); }, { k: 'voice-adv', aria: adv ? 'Masquer les réglages avancés' : 'Afficher les réglages avancés' }), more)];
  }
  // Which mic I listen on (from #59, by overspend1): automatic (the system's default, or on a Mac the built-in mic while
  // that's a Bluetooth headset, which would drop to call-quality sound), or one picked here, kept while it's unplugged.
  function micPicker(v) {
    if (!v.mics?.length) return null;
    const gone = v.mic && !v.mics.some((m) => m.id === v.mic);
    return el('div', { className: 'reveal', 'data-anim': 'mic' },
      el('p', { className: 'sub', textContent: 'Microphone' }),
      el('span', { className: 'px field select' },
        el('select', { 'aria-label': 'Microphone', 'data-k': 'mic', on: { change: (e) => act(`mic:${e.target.value}`) } },
          el('option', { value: '', textContent: v.micAuto ? `Automatique (${v.micAuto})` : 'Automatique', selected: !v.mic }),
          v.mics.map((m) => el('option', { value: m.id, textContent: m.name, selected: m.id === v.mic })),
          gone ? el('option', { value: v.mic, textContent: 'Micro choisi (débranché, mode automatique)', selected: true }) : null)));
  }
  // The language I listen for (macOS). 'auto' follows the Mac's own languages; a locale id names one. langOnline: true when
  // Apple's servers recognise it (the audio leaves this Mac); null when unknown, which is what Arabic and Hebrew do today.
  const SPEAK_LANGS = [['auto', 'Automatique (langues de mon Mac)'], ['en-US', 'English · Anglais'], ['ar-SA', 'العربية · Arabe'], ['he-IL', 'עברית · Hébreu'],
    ['es-ES', 'Español · Espagnol'], ['fr-FR', 'Français'], ['de-DE', 'Deutsch · Allemand'], ['it-IT', 'Italiano · Italien'],
    ['pt-BR', 'Português · Portugais'], ['ja-JP', '日本語 · Japonais'], ['ko-KR', '한국어 · Coréen'], ['zh-CN', '中文 · Chinois'], ['hi-IN', 'हिन्दी · Hindi']];
  const SPEAK_ONLINE = 'Cette langue passe par les serveurs d’Apple. Ajoute-la dans Dictée, dans les Réglages Système, pour qu’elle reste sur ce Mac.';
  // The Speak in select, shown on a Mac while voice control is on, with the online hint under it when it applies.
  function speakPicker(v) {
    const lang = v.lang ?? 'auto';
    const online = v.langOnline === true || (['ar-SA', 'he-IL'].includes(lang) && v.langOnline == null);
    return el('div', { className: 'reveal', 'data-anim': 'speakin' },
      el('p', { className: 'sub', textContent: 'Langue parlée' }),
      el('p', { className: 'why wrap', textContent: 'La langue dans laquelle tu me parles.' }),
      el('span', { className: 'px field select' },
        el('select', { 'aria-label': 'Langue parlée', 'data-k': 'speechlang', on: { change: (e) => act(`speechlang:${e.target.value}`) } },
          SPEAK_LANGS.map(([code, label]) => el('option', { value: code, textContent: label, dir: 'auto', selected: code === lang })))),
      online ? el('p', { className: 'why wrap', role: 'status', textContent: SPEAK_ONLINE }) : null);
  }
  // Wayland: the commands to bind to keys in the desktop's settings (no app may hold its own shortcuts there).
  // A command shows only after copying it failed, so it can be copied by hand.
  const BIND_ROWS = [['talk', 'Me parler'], ['summon', 'M’afficher ou me masquer'], ['ask', 'Me poser une question'], ['list', 'Ta liste'], ['panel', 'Ce panneau']];
  // The keys that work from anywhere. On Wayland no app may hold its own, so it lists the commands to bind instead.
  const SHORTCUT_LABELS = { summon: 'M’afficher ou me masquer', snap: 'Question sur une zone de l’écran', list: 'Afficher ta liste' };
  function shortcutsPage() {
    const b = state.bind, sc = state.shortcuts, w = state.writeKeys;
    if (b) {
      return [group('Raccourcis', 'Ajoute-les comme raccourcis personnalisés dans les réglages du clavier, avec les touches de ton choix.', null,
        BIND_ROWS.filter(([k]) => b[k]).map(([k, label]) => el('div', { className: 'setting' },
          el('span', {}, label, ui.bindShown.has(k) ? el('small', { className: 'cmd', textContent: b[k] }) : null),
          link('Copier', () => send({ type: 'copy_bind', which: k }), { k: `bind-${k}`, aria: `Copier la commande : ${label.toLowerCase()}` }))))];
    }
    if (!sc) return [group('Raccourcis', 'Cet ordinateur n’autorise pas les raccourcis qui fonctionnent partout.', null)];
    // Every shortcut in one list. Two-key pairs are picked; the others are recorded (Changer, then the new keys).
    const pairRow = (label, hint, k, pairs, value, pick, tips) => el('div', { className: 'slot' },
      el('div', { className: 'setting' }, el('span', {}, label, el('small', { className: 'wrap', textContent: hint }))),
      picks(label, pairs, value, pick, k, tips));
    return [
      group('Raccourcis', 'Ils marchent partout, même quand je suis caché.', null,
        sc.talk ? pairRow('Me parler', 'Maintiens les deux touches pour parler. Tape-les pour parler en mains libres.', 'talk', sc.talk.pairs, sc.talk.value, (x) => act(`talk:${x}`),
          Object.fromEntries(sc.talk.pairs.map(([id, keys]) => [id, `Maintiens ${keys} pour parler. Si ce sont aussi tes touches de frappe, les deux permutent.`]))) : null,
        w ? pairRow('M’écrire', 'Appuie brièvement sur les deux touches pour ouvrir une zone de texte près du curseur.', 'write', [...w.pairs, ['off', 'Désactivé']], w.value, (x) => act(`write:${x}`),
          Object.fromEntries([...w.pairs.map(([id, keys]) => [id, `Appuie brièvement sur ${keys} ensemble, n’importe où, pour m’écrire.`]),
            ['off', 'Aucune pression n’ouvre la zone de texte, donc les touches restent libres pour d’autres applis. Le bouton Demander de l’Accueil l’ouvre toujours.']])) : null,
        sc.keys.map(({ id, words }) => {
          const rec = ui.rec === id, label = SHORTCUT_LABELS[id] ?? id;
          return el('div', { className: `setting${rec ? ' recording' : ''}` },
            el('span', {}, label, el('small', { textContent: rec ? 'Appuie sur les nouvelles touches… (Échap annule)' : words, 'aria-live': rec ? 'polite' : null })),
            link(rec ? 'Annuler' : 'Changer', () => { ui.rec = rec ? null : id; render(`rec-${id}`); }, { k: `rec-${id}`, aria: rec ? `Arrêter de changer les touches : ${label.toLowerCase()}` : `Changer les touches : ${label.toLowerCase()}` }));
        }),
        sc.highlight ? el('div', { className: 'setting' }, el('span', {}, 'Surligner', el('small', { className: 'wrap', textContent: sc.highlight.note })),
          el('span', { className: 'keys-fixed', textContent: sc.highlight.words ?? 'Désactivé' })) : null,
        el('div', { className: 'setting' }, el('span', {}, 'M’arrêter', el('small', { className: 'wrap', textContent: 'Coupe ma réponse ou raccroche l’appel Live.' })),
          el('span', { className: 'keys-fixed', textContent: 'Échap' }))),
    ];
  }
  // Things I do on my own through the day.
  function routinesTab() {
    const f = state.focus;
    return { body: [
      group(null, 'Ce que je fais de moi-même au fil de la journée.', null,
        state.brief ? toggle('Point du matin', 'La première fois que tu me parles chaque jour, je commence par ce qui est à faire.', state.brief.on, () => act('morningbrief'), 'morningbrief') : null,
        state.brief?.on && state.brief.canTodoist ? toggle('Inclure Todoist', 'Je lis ta fenêtre Todoist (je l’ouvre si besoin). Reste connecté.', state.brief.todoist, () => act('brieftodoist'), 'brieftodoist') : null,
        f ? el('div', { className: 'setting' },
          el('span', {}, f.until ? 'Session de concentration en cours' : 'Distractions à éviter',
            el('small', { className: 'wrap', textContent: f.until ? `Jusqu’à ${new Date(f.until).toLocaleTimeString('fr-FR', { hour: 'numeric', minute: '2-digit' })}${f.task ? ` · ${f.task}` : ''}` : `Dis « concentre-toi pendant 30 minutes ». Je surveille : ${f.list.slice(0, 4).join(', ')}${f.list.length > 4 ? '…' : ''}` })),
          f.until ? link('Arrêter', () => act('focusstop'), { k: 'focusstop', aria: 'Arrêter la session de concentration' }) : link('Modifier', () => act('distractions'), { k: 'distractions', aria: 'Modifier la liste des distractions' })) : null),
      jobGroup(),
    ] };
  }
  // Work an agent does at set times. They're made by asking (schedule_job); here they're run, paused or removed.
  function jobGroup() {
    const jobs = state.jobs ?? [];
    return group('Tâches planifiées', 'Du travail qu’un agent fait pour toi à heures fixes. Demande-moi d’en planifier une.', jobs.length || null,
      jobs.length ? el('ul', { className: 'list', 'aria-label': 'Tâches planifiées' }, jobs.map((j) => el('li', { className: 'item mem' },
        el('span', { className: 'text', dir: 'auto', title: j.title }, j.title,
          el('small', { textContent: `${j.next}${j.repeat ? ` · ↻ ${j.repeat}` : ''}` }),
          j.last ? el('small', { className: j.bad ? 'late' : '', textContent: j.last, title: j.last }) : null),
        el('span', { className: 'row-btns' },
          link('Lancer maintenant', () => act(`job:run:${j.id}`), { k: `job:run:${j.id}`, aria: `Lancer ${j.title} maintenant` }),
          link(j.paused ? 'Reprendre' : 'Pause', () => act(`job:${j.paused ? 'resume' : 'pause'}:${j.id}`), { k: `job:pause:${j.id}`, aria: `${j.paused ? 'Reprendre' : 'Pause'} ${j.title}` }),
          armed('Retirer', 'Confirmer', `job:remove:${j.id}`, `job:remove:${j.id}`, `Retirer ${j.title}`))))) : el('p', { className: 'empty', textContent: 'Aucune tâche planifiée pour l’instant.' }));
  }
  // Apps and services I use through their MCP servers. They're added by asking me (I find the server, ask before
  // connecting, and take any key in the chat input); here they're switched off, signed in to or removed.
  const CONN_STATE = { connected: (x) => `Connecté · ${x.toolCount} outil${x.toolCount > 1 ? 's' : ''}`, 'needs-login': () => 'Connexion requise', 'needs-key': (x) => `Clé requise${x.error ? ` (${x.error.replace(/^needs /, '')})` : ''}`,
    error: (x) => `Ne fonctionne pas : ${x.error ?? 'pas de réponse'}`, off: () => 'Désactivé', connecting: () => 'Connexion…', idle: () => 'Pas encore connecté' };
  function connectionsTab() {
    const list = state.connections ?? [];
    const { box, nav } = paged('connections', list, (x) => {
      const bad = x.state === 'error' || x.state === 'needs-key' || x.state === 'needs-login';
      return el('li', { className: 'acct' }, el('div', { className: 'setting' },
        el('span', { id: `lbl-mcp-${x.name}` }, el('span', { className: 'acct-name' }, x.name, x.state === 'connected' ? el('span', { className: 'led on', role: 'img', 'aria-label': 'Connecté', 'data-tip': 'Connecté' }) : null),
          el('small', { className: bad ? 'late' : '', textContent: (CONN_STATE[x.state] ?? CONN_STATE.idle)(x), title: x.where })),
        el('span', { className: 'row-btns' },
          x.state === 'needs-login' ? link('Se connecter', () => act(`mcp:login:${x.name}`, true), { k: `mcp:login:${x.name}`, aria: `Se connecter à ${x.name}` }) : null,
          armed('Retirer', 'Confirmer', `mcp:remove:${x.name}`, `mcp:remove:${x.name}`, `Retirer la connexion ${x.name} et ses clés`),
          el('button', { className: 'px switch', type: 'button', role: 'switch', 'aria-checked': String(!!x.enabled), 'aria-labelledby': `lbl-mcp-${x.name}`, 'data-k': `mcp:sw:${x.name}`,
            on: { click: () => act(`mcp:${x.enabled ? 'off' : 'on'}:${x.name}`) } }))));
    }, { label: 'Connexions', empty: 'Aucune appli connectée pour l’instant.' });
    return {
      body: [group(null, 'Des applis comme Linear et Notion que je peux utiliser pour toi.', null), el('div', { className: 'group paged' }, box)],
      foot: foot(btn('Connecter une appli', () => act('askconnect', true), { k: 'askconnect' }), nav),
    };
  }
  // Small line icons for the General page's rows (decorative: each row's words say it all).
  const ICONS = {
    sound: 'M3 9h4l5-4v14l-5-4H3zM16 9a4 4 0 0 1 0 6',
    pin: 'M12 21s-6-6-6-11a6 6 0 0 1 12 0c0 5-6 11-6 11zM12 8v4',
    game: 'M6 8h12a3 3 0 0 1 3 3v3a3 3 0 0 1-5 2l-1-1H9l-1 1a3 3 0 0 1-5-2v-3a3 3 0 0 1 3-3zM8 11v3M6.5 12.5h3',
    power: 'M12 3v8M7 6a7 7 0 1 0 10 0',
    files: 'M5 3h9l5 5v13H5zM14 3v5h5M8 13h8M8 17h5',
    bolt: 'M13 2L5 14h6l-1 8 8-12h-6z',
    learn: 'M3 8l9-4 9 4-9 4zM7 10v5c0 2 10 2 10 0v-5',
    sync: 'M4 12a8 8 0 0 1 14-5l2 2M20 12a8 8 0 0 1-14 5l-2-2M20 4v5h-5M4 20v-5h5',
  };
  const ico = (name) => { const n = el('span', { className: 'ico', 'aria-hidden': 'true' }); n.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${ICONS[name]}"/></svg>`; return n; };
  // A label with its icon in front.
  const withIco = (name, text) => el('span', { className: 'lbl' }, ico(name), text);
  // What I may do: a preset, or Personnalisé to set each permission. Each preset is the three switches the sidecar
  // already has (actions, skipAllow, learnSkills); picking one flips the ones that differ.
  const PERM_PRESETS = {
    prudent: { actions: false, skipAllow: false, learnSkills: false, terminal: false, externalAgents: false },
    balanced: { actions: true, skipAllow: false, learnSkills: true, terminal: true, externalAgents: true },
    free: { actions: true, skipAllow: true, learnSkills: true, terminal: true, externalAgents: true },
  };
  const PERM_IDS = { actions: 'actions', skipAllow: 'skipallow', learnSkills: 'learnskills', terminal: 'terminal', externalAgents: 'externalagents' };
  const permNow = () => ({ actions: !!state.actions, skipAllow: !!state.actions && !!state.skipAllow, learnSkills: state.learnSkills == null ? null : !!state.learnSkills, terminal: state.terminal == null ? null : !!state.terminal, externalAgents: state.externalAgents == null ? null : !!state.externalAgents });
  function permPreset() {
    const now = permNow();
    return Object.keys(PERM_PRESETS).find((k) => Object.entries(PERM_PRESETS[k]).every(([x, v]) => now[x] == null || now[x] === v)) ?? 'custom';
  }
  function applyPreset(k) {
    if (k === 'custom') { ui.perm = 'custom'; render('perm:custom'); return; }
    ui.perm = null;
    const want = PERM_PRESETS[k], now = permNow();
    // Actions first: skipping Allow only counts while actions are on.
    for (const x of ['actions', 'skipAllow', 'learnSkills', 'terminal', 'externalAgents']) {
      if (now[x] == null) continue;
      const cur = x === 'skipAllow' ? !!state.skipAllow : now[x];
      if (cur !== want[x]) act(PERM_IDS[x]);
    }
  }
  function generalPage() {
    const preset = ui.perm === 'custom' ? 'custom' : permPreset();
    const allow = (on) => (on ? 'Autorisé' : 'Interdit');
    return [
      group('Autorisations', 'Ce que j’ai le droit de faire sur ton ordinateur.', null,
        picks('Autorisations', [['prudent', 'Prudent'], ['balanced', 'Équilibré'], ['free', 'Libre'], ['custom', 'Personnalisé']], preset, applyPreset, 'perm', {
          prudent: 'Je regarde et je réponds, mais je ne modifie rien et je ne lance aucune commande.',
          balanced: 'Je peux modifier des fichiers et lancer des commandes, en te demandant avant chaque étape risquée.',
          free: 'Je fais tout sans demander. Les étapes bloquées par sécurité restent bloquées.',
          custom: 'Tu choisis toi-même chaque autorisation ci-dessous.',
        }),
        preset === 'custom' ? el('div', { className: 'reveal', 'data-anim': 'perm-custom' },
          toggle(withIco('files', 'Modifier des fichiers et lancer des commandes'), `${allow(state.actions)} · et piloter tes autres applis`, state.actions, () => act('actions'), 'actions'),
          toggle(withIco('bolt', 'Agir sans demander'), state.actions ? `${allow(state.skipAllow)} · les étapes bloquées restent bloquées` : 'Nécessite l’autorisation ci-dessus', state.actions && state.skipAllow, () => { if (state.actions) act('skipallow'); }, 'skipallow'),
          state.terminal != null ? toggle(withIco('bolt', 'Taper des commandes dans le terminal'), state.actions ? `${allow(state.terminal)} · les commandes dangereuses restent bloquées, les douteuses demandent ton accord` : 'Nécessite la première autorisation', state.actions && state.terminal, () => { if (state.actions) act('terminal'); }, 'terminal') : null,
          state.externalAgents != null ? toggle(withIco('bolt', 'Laisser Codex et Claude Code utiliser mes outils'), `${allow(state.externalAgents)} · regarder l’écran et agir dans tes applis, ${state.actions && state.skipAllow ? 'sans demander' : 'en te demandant avant chaque action'}`, state.externalAgents, () => act('externalagents'), 'externalagents') : null,
          state.learnSkills != null ? toggle(withIco('learn', 'Apprendre des compétences'), `${allow(state.learnSkills)} · je garde la marche à suivre d’une longue tâche réussie`, state.learnSkills, () => act('learnskills'), 'learnskills') : null) : null),
      group('Comportement', null, null,
        toggle(withIco('sound', 'Effets sonores'), 'Des petits sons quand j’écoute ou que je réponds.', state.sound, () => act('sound'), 'sound'),
        state.login ? toggle(withIco('power', 'Ouvrir à la connexion'), 'Je démarre avec ton ordinateur.', state.login.on, () => act('login'), 'login') : null,
        state.gameMode != null ? toggle(withIco('game', 'Mode jeu'), 'En plein écran, je passe sur le bord de l’écran. Désactivé : je disparais, et je reviens si tu me parles.', state.gameMode, () => act('gamemode'), 'gamemode') : null,
        state.notch != null ? el('div', { className: 'slot' },
          el('div', { className: 'setting' }, el('span', {}, withIco('pin', 'Où j’apparais'), el('small', { textContent: 'Près de ton curseur, ou depuis le haut de l’écran.' }))),
          picks('Où j’apparais', [['fixe', 'Fixe'], ['off', 'Près du curseur'], ['drop', 'Capsule'], ...(state.notchReal ? [['spread', 'Encoche']] : [])], state.notch, (x) => act(`notch_${x}`), 'notch',
            { fixe: 'Toujours visible là où tu le poses : glisse-le pour le déplacer, clique pour lui parler, double-clique pour écrire.', off: 'Tout près de ton curseur, il te suit.', spread: 'Tout dans l’encoche, qui s’élargit sur les côtés.', drop: state.notchReal ? 'Tout dans une capsule qui descend de l’encoche.' : 'Tout dans une capsule en haut de l’écran.' })) : null,
        state.remote ? el('div', { className: 'slot' },
          el('div', { className: 'setting' }, el('span', {}, withIco('bolt', 'Accès à distance'), el('small', { textContent: state.remote.error || (state.remote.mode === 'off' ? 'Une autre IA à toi peut aider depuis un autre ordinateur, par ton réseau Tailscale.' : state.remote.until ? `Contrôle total jusqu’à ${new Date(state.remote.until).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}, puis lecture seule` : `Ouvert sur ${state.remote.url || '…'}`) })),
            state.remote.url ? [link('Copier le code', () => act('remotecopy'), { k: 'remotecopy', aria: 'Copier l’adresse et le code de l’accès à distance' }), link('Changer le code', () => act('remotenew'), { k: 'remotenew', aria: 'Créer un nouveau code ; l’ancien ne marchera plus' })] : null),
          picks('Accès à distance', [['off', 'Désactivé'], ['lecture', 'Lecture'], ['auto', 'Avec accord'], ['total', 'Total']], state.remote.mode, (x) => act(`remote_${x}`), 'remote',
            { off: 'Personne ne peut se connecter.', lecture: 'Regarder l’écran, lire des fichiers. Aucune action.', auto: 'Chaque action attend ton accord sur ce PC.', total: 'Agit sans demander pendant deux heures, puis revient en lecture.' })) : null,
        state.sync ? el('div', { className: 'setting' },
          el('span', {}, withIco('sync', 'Synchroniser la mémoire'), el('small', { title: state.sync.dir, textContent: !state.sync.dir ? 'Partage les rappels et la mémoire avec ton autre ordinateur' : state.sync.error ? `Pas de synchro : ${state.sync.error}` : `Via ${state.sync.dir.split(/[\\/]/).filter(Boolean).pop()}${state.sync.at ? ` · ${new Date(state.sync.at).toLocaleTimeString('fr-FR', { hour: 'numeric', minute: '2-digit' })}` : ''}` })),
          state.sync.dir ? [state.sync.paused ? link('Synchroniser quand même', () => act('syncallow'), { k: 'syncallow', danger: true, aria: 'Synchroniser quand même, en supprimant ces éléments sur tous les ordinateurs' }) : null,
            link('Arrêter', () => act('syncstop'), { k: 'syncstop', aria: 'Arrêter la synchro de la mémoire' })] : link('Configurer', () => act('syncsetup'), { k: 'syncsetup', aria: 'Configurer la synchro de la mémoire' })) : null),
      // Help (it was on the About page): the setup guide, the logs and a diagnostics file to send.
      group('Aide', null, null,
        el('div', { className: 'links' },
          link('Guide de démarrage', () => act('setup', true), { k: 'setup' }),
          link('Afficher les journaux', () => act('logs'), { k: 'logs' }),
          link('Enregistrer les diagnostics', () => act('diagnostics'), { k: 'diagnostics', aria: 'Enregistrer un fichier de diagnostic à envoyer en cas de problème' }),
          // Only once there is one: the latest error anyone saw, in full, for pasting into a report.
          state.problem ? link('Copier la dernière erreur', copyProblem, { k: 'copy-problem' }) : null)),
    ];
  }
  // ---------------------------------------------------------------- Second brain
  // A folder of their notes the chat works from (secondbrain.mjs): an existing one, its locations found by name and
  // any of them chosen by hand, or a new one made from a parent folder and a name. The sidecar checks every path
  // (inside the home folder) and says what's there; folders are chosen in the system's dialog (pick_folder, main.rs).
  const SB_LOCS = [
    ['root', 'Racine', 'Ses règles (AGENTS.md) ; les chemins relatifs partent d’ici'],
    ['raw', 'Preuves brutes', 'Preuves non modifiées : je les lis, sans jamais les changer', '_raw'],
    ['context', 'Contexte (wiki)', 'Mémoire résumée, en mots seulement', '_context'],
    ['research', 'Recherche', 'Synthèses construites à partir du contexte', '_research'],
    ['projects', 'Projets', 'Chacun est autonome', 'projects'],
    ['agents', 'Dossier des agents', 'Son dossier skills/ est listé avec tes compétences', '.agents'],
  ];
  const SB_STATUS = { found: 'Trouvé', missing: 'Manquant', 'will create': 'Sera créé' };
  const sepOf = (p) => (/^[a-z]:\\/i.test(p) || (p.includes('\\') && !p.includes('/')) ? '\\' : '/');
  const joinPath = (dir, name) => (dir && name ? `${dir.replace(/[\\/]+$/, '')}${sepOf(dir)}${name}` : '');
  // The page's own copy of what's being set: the mode, the locations typed or found, the ones chosen by hand (never
  // refilled), the new one's parent and name, and the sidecar's last check (seq: only the latest answer counts).
  function sbInit() {
    const b = state.secondBrain ?? {}, saved = b.saved ?? {}, using = b.using ?? {};
    const form = Object.fromEntries(SB_LOCS.map(([k]) => [k, saved[k] || using[k] || '']));
    // A new one starts as ~/Desktop/<First> OS (the sidecar's name for it, the setup guide's default too); both can be changed.
    ui.sb = { savedKey: JSON.stringify(b.saved ?? null), mode: 'existing', form, over: new Set(SB_LOCS.map(([k]) => k).filter((k) => k !== 'root' && saved[k])), parent: b.home ? joinPath(b.home, 'Desktop') : '', name: b.name || 'Second Brain', status: null, found: {}, seq: 0, fill: false };
    if (form.root) sbCheck();
  }
  function sbCheck(fill = false) {
    const sb = ui.sb;
    sb.seq += 1; if (fill) sb.fill = true;
    send({ type: 'secondbrain', op: 'check', mode: sb.mode, form: sb.form, seq: sb.seq });
  }
  // Create: root is parent + name, and each location not chosen by hand is its default name in it.
  function sbDefaults() {
    const sb = ui.sb, root = joinPath(sb.parent, sb.name.trim());
    sb.form.root = root;
    for (const [k, , , name] of SB_LOCS) if (k !== 'root' && !sb.over.has(k)) sb.form[k] = root ? joinPath(root, name) : '';
  }
  function sbMode(m) {
    const sb = ui.sb;
    if (sb.mode === m) return;
    sb.mode = m; sb.over.clear(); sb.status = null;
    if (m === 'create') sbDefaults(); else { const b = state.secondBrain ?? {}; for (const [k] of SB_LOCS) sb.form[k] = b.saved?.[k] || b.using?.[k] || ''; }
    render(`sbmode:${m}`);
    if (sb.form.root) sbCheck(m === 'existing');
  }
  const pickFor = (title, start) => invoke('pick_folder', { title, start: start || state.secondBrain?.using?.root || null }).catch(() => null);
  async function sbChoose(k) {
    const sb = ui.sb, label = SB_LOCS.find(([x]) => x === k)[1];
    const dir = await pickFor(k === 'root' ? 'Choisis ton dossier de second cerveau' : `Choisis le dossier « ${label.toLowerCase()} »`, sb.form[k] || sb.form.root);
    if (!dir) return;
    sb.form[k] = dir;
    if (k === 'root') { for (const [x] of SB_LOCS) if (x !== 'root' && !sb.over.has(x)) sb.form[x] = ''; } else sb.over.add(k);
    render(`sbpick:${k}`); sbCheck(k === 'root');
  }
  async function sbParent() {
    const dir = await pickFor('Choisis où créer ton second cerveau', ui.sb.parent);
    if (!dir) return;
    ui.sb.parent = dir; sbDefaults(); render('sbparent'); sbCheck();
  }
  // Back to what's found in the root (existing) or the default name (create).
  function sbAuto(k) {
    const sb = ui.sb;
    sb.over.delete(k);
    if (sb.mode === 'create') sbDefaults(); else sb.form[k] = sb.found?.[k] || '';
    render(`sbpick:${k}`); sbCheck();
  }
  let sbTimer = 0;
  function onBrain(m) {
    const sb = ui.sb;
    if (!sb) return;
    if (m.op === 'created') { ui.sb = null; return; } // the new state brings it in as the one in use
    if (m.op !== 'check' || m.seq !== sb.seq) return;
    sb.status = m.status; sb.found = m.found ?? {};
    if (sb.fill && sb.mode === 'existing') {
      sb.fill = false;
      for (const [k] of SB_LOCS) if (k !== 'root' && !sb.over.has(k)) sb.form[k] = sb.found[k] || '';
      return sbCheck();
    }
    if (tab === 'secondbrain') render();
  }
  function sbRow(k, label, hint) {
    const sb = ui.sb, st = sb.status?.[k], p = sb.form[k];
    const create = sb.mode === 'create', over = sb.over.has(k);
    const line = !p ? (k === 'root' ? (create ? 'Choisis un dossier parent et un nom' : 'Choisis un dossier') : create ? 'Pas encore créé' : 'Rien trouvé dans la racine. Je regarde à nouveau à chaque nouvelle discussion.')
      : st ? (st.status === 'bad' ? st.why : `${SB_STATUS[st.status] ?? ''}${over ? ' · choisi à la main' : ''}`) : 'Vérification…';
    const bad = st && p && (st.status === 'bad' || st.status === 'missing');
    return el('div', { className: 'setting' },
      el('span', { id: `lbl-sb-${k}` }, label, el('small', { title: p || hint, textContent: p || hint }),
        el('small', { className: `wrap${bad ? ' late' : st?.status === 'found' || st?.status === 'will create' ? ' ok' : ''}`, textContent: line }),
        st?.warn && p ? el('small', { className: 'wrap late', textContent: st.warn }) : null),
      el('span', { className: 'links' },
        over ? link(create ? 'Par défaut' : 'Auto', () => sbAuto(k), { k: `sbauto:${k}`, aria: `${label} : retour ${create ? 'au nom par défaut' : 'à ce qui est trouvé dans la racine'}` }) : null,
        create && k === 'root' ? null : link('Choisir un dossier…', () => sbChoose(k), { k: `sbpick:${k}`, aria: `Choisir le dossier « ${label} »` })));
  }
  function secondBrainPage() {
    // Saved, cleared or made (the saved setting changed): start again from it.
    if (!ui.sb || ui.sb.savedKey !== JSON.stringify(state.secondBrain?.saved ?? null)) sbInit();
    const sb = ui.sb, b = state.secondBrain ?? {}, create = sb.mode === 'create';
    const nameField = el('span', { className: 'px field' }, el('input', {
      id: 'sb-name', value: sb.name, placeholder: 'Second cerveau', 'aria-label': 'Nom du dossier du nouveau second cerveau', type: 'text', autocomplete: 'off', spellcheck: false, maxLength: 80,
      on: { input: (e) => { sb.name = e.target.value.replace(/[\\/:]/g, ''); sbDefaults(); clearTimeout(sbTimer); sbTimer = setTimeout(() => sbCheck(), 250); } } }));
    const using = b.using?.root;
    const save = () => send({ type: 'secondbrain', op: create ? 'create' : 'save', form: sb.form });
    return [
      group('Second cerveau', 'Un dossier de tes notes dont je me sers : ses règles, ses fichiers et ses compétences.', null,
        el('div', { className: 'setting' },
          el('span', {}, 'Utilisé', el('small', { title: using || '', textContent: using || (b.missing ? `Introuvable : ${b.saved?.root}` : 'Aucun pour l’instant') }),
            b.found?.length ? el('small', { className: 'wrap', textContent: `Trouvé : ${b.found.join(', ')}` }) : null),
          b.saved ? link('Effacer', () => act('secondbrainclear'), { k: 'secondbrainclear', aria: 'Ne plus utiliser le dossier de second cerveau' }) : null),
        picks('Pour démarrer', [['existing', 'Utiliser un dossier existant'], ['create', 'En créer un nouveau']], sb.mode, sbMode, 'sbmode',
          { existing: 'Choisis son dossier ; je trouve le reste par le nom.', create: 'Choisis où et un nom ; je crée les dossiers et les fichiers de départ.' })),
      create ? group('Nouveau', 'Créé avec AGENTS.md et les fichiers d’index. Rien de ce qui existe déjà n’est écrasé.', null,
        el('div', { className: 'setting' },
          el('span', {}, 'Dossier parent', el('small', { title: sb.parent, textContent: sb.parent || 'Où le créer' })),
          link('Choisir un dossier…', sbParent, { k: 'sbparent', aria: 'Choisir le dossier où créer le second cerveau' })),
        el('div', { className: 'keyform' }, nameField)) : null,
      group('Emplacements', 'En dehors de la racine, c’est possible tant que c’est dans ton dossier personnel.', null, SB_LOCS.map(([k, label, hint]) => sbRow(k, label, hint))),
      foot(el('span', { className: 'links' },
        btn(create ? 'Créer' : 'Enregistrer', save, { k: 'sbsave', kind: 'primary', disabled: !sb.form.root || SB_LOCS.some(([k]) => sb.status?.[k]?.status === 'bad') })), null),
    ];
  }
  // ---------------------------------------------------------------- What's new
  // One change per row, from whatsnew.json (written with each commit): this update's first, lit, then the rest.
  // This update: everything since the version they updated from (whatsNewFrom), else this version's own.
  let news = null;
  fetch('whatsnew.json').then((r) => r.json()).then((d) => { news = Array.isArray(d?.updates) ? d.updates : []; })
    .catch(() => { news = []; }).finally(() => { if (state && tab === 'whatsnew') render(); });
  const KIND = { new: 'Nouveau', improved: 'Amélioré', fixed: 'Corrigé', removed: 'Retiré' };
  const later = (a, b) => {
    const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
    return false;
  };
  function whatsNewPage() {
    if (!news) return [];
    const from = state.whatsNewFrom, now = state.version;
    const fresh = (u) => u.version == null || (from ? later(u.version, from) && !later(u.version, now) : u.version === now);
    const all = news.flatMap((u) => (u.items ?? []).map((it) => ({ ...it, version: u.version, date: u.date, fresh: fresh(u) })));
    all.sort((a, b) => b.fresh - a.fresh);
    const lit = all.filter((r) => r.fresh).length;
    const day = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
    const { box, nav } = paged('whatsnew', all, (r) => el('li', { className: `item wn${r.fresh ? ' fresh' : ''}` },
        el('div', { className: 'wn-top' },
          el('span', { className: 'wn-title', textContent: r.title }),
          el('span', { className: `wn-kind k-${r.kind}`, textContent: KIND[r.kind] ?? r.kind })),
        el('span', { className: 'wn-date', textContent: `${day(r.date)} · ${r.version ? `v${r.version}` : 'Pas encore sortie'}` }),
        el('p', { className: 'wn-text', textContent: r.text }),
        r.fresh ? el('span', { className: 'sr-only', textContent: 'Dans cette mise à jour.' }) : null),
    { label: 'Nouveautés', empty: 'Rien ici pour l’instant.' });
    return [
      el('div', { className: 'group paged' }, el('div', { className: 'ghead' },
        el('h2', {}, 'Nouveautés', el('span', { className: 'n', textContent: `v${now}` })),
        el('p', { textContent: lit ? (lit === 1 ? 'La nouveauté en surbrillance est celle de cette mise à jour.' : `Les ${lit} en surbrillance sont les nouveautés de cette mise à jour.`) : 'Tout ce que j’ai changé récemment, les plus récents d’abord.' })), box),
      foot(null, nav),
    ];
  }

  // ---------------------------------------------------------------- render
  const PANES = { home, memory, abilities: abilitiesPage, model: modelPage, appearance: appearancePage, voice: voicePage, shortcuts: shortcutsPage, general: generalPage, secondbrain: secondBrainPage, whatsnew: whatsNewPage };
  // focusKey: what to focus after (a data-k, or an element id); otherwise whatever had focus keeps it.
  function render(focusKey, animate = false) {
    if (!state) return;
    const active = document.activeElement;
    // Never rebuild under someone typing a key: catch up when they leave the field.
    if (!focusKey && !animate && active?.tagName === 'INPUT' && active.closest('.pane')) { deferred = true; return; }
    deferred = false;
    const keep = focusKey ?? active?.dataset?.k ?? (active?.id?.startsWith('key-') ? active.id : null);
    hideTip();
    const scroll = $('pane-' + tab).closest('.body').scrollTop;
    head();
    const pane = $(`pane-${tab}`);
    const same = render.tab === tab; render.tab = tab;
    const before = new Set([...pane.querySelectorAll('[data-anim]')].filter(shown).map((n) => n.dataset.anim));
    // A page with a list fits it to the room left and pages it; any other page scrolls.
    const draw = () => { pane.replaceChildren(...PANES[tab]().flat().filter(Boolean));
    pane.classList.toggle('paged', !!pane.querySelector('.pagebox')); keepGone(); };
    draw();
    // Lists show as many rows as fit: drawn once to measure, again if a different number fits.
    if (fit()) draw();
    pane.closest('.body').scrollTop = scroll;
    if (same && !animate) for (const n of pane.querySelectorAll('[data-anim]')) if (shown(n) && !before.has(n.dataset.anim)) grow(n, true);
    // Rows fill in one after another (a page's worth; the rest come with the last), only when it opens or
    // the tab changes, never on the updates that arrive while it's open.
    pane.classList.toggle('enter', animate);
    if (animate) {
      let i = 0;
      for (const n of pane.children) { n.style.setProperty('--i', Math.min(i++, 10)); for (const li of n.querySelectorAll('.list > li')) li.style.setProperty('--i', Math.min(i++, 10)); }
      clearTimeout(render.t); render.t = setTimeout(() => pane.classList.remove('enter'), 600);
    }
    if (keep) (document.querySelector(`.pane [data-k="${CSS.escape(keep)}"]`) ?? document.getElementById(keep))?.focus();
  }
  document.addEventListener('focusout', (e) => { if (deferred && e.target.tagName === 'INPUT') setTimeout(() => deferred && render(), 0); });
  // The window changes size with the screen it opens on: as many rows as fit there.
  let resizeTimer = 0;
  addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => state && render(), 120); });

  // copy: the app has the full error behind this line; Copy details puts it on the clipboard (and the note stays
  // up longer, to leave time to press it).
  const copyProblem = () => send({ type: 'copy_problem', from: 'panel' });
  let noteTimer = 0;
  function note(text, bad = false, copy = false) {
    const n = $('note');
    n.replaceChildren(el('span', { textContent: text, title: text }), ...(copy ? [link('Copier les détails', copyProblem, { k: 'note-copy' })] : []));
    n.removeAttribute('title'); n.className = `note${bad ? ' bad' : ''}`; n.hidden = false;
    clearTimeout(noteTimer); noteTimer = setTimeout(() => { n.hidden = true; }, copy ? 20000 : bad ? 9000 : 5000);
  }

  // ---------------------------------------------------------------- sidebar and keys
  const TABS = Object.keys(PANES);
  const navi = (t) => $(`nav-${t}`);
  function show(name, focus = false) {
    // Pages that became Abilities tabs (and Memory's old Skills tab) open that tab.
    if (ABILITY_TABS.some(([id]) => id === name)) { ui.tabs.abilities = name; name = 'abilities'; }
    if (name === 'speaking' || name === 'listening') name = 'voice'; // the two old pages are one now
    if (!PANES[name]) name = name === 'settings' ? 'model' : 'home';
    const changed = name !== tab;
    if (!changed && !focus) return;
    tab = name;
    disarm(); ui.key = null; ui.rec = null;
    for (const t of TABS) {
      if (t === name) navi(t).setAttribute('aria-current', 'page'); else navi(t).removeAttribute('aria-current');
      $(`pane-${t}`).hidden = t !== name;
    }
    $('pane-' + name).closest('.body').scrollTop = 0;
    render(null, changed);
    const t = navi(name);
    if (changed) { t.classList.remove('ping'); void t.offsetWidth; t.classList.add('ping'); }
    if (focus) t.focus();
  }
  document.querySelector('.side').addEventListener('animationend', (e) => e.target.classList.remove('ping'));
  for (const t of TABS) navi(t).addEventListener('click', () => show(t));
  // Up and down walk the sidebar (Home and End jump to its ends); Tab goes on into the page.
  document.querySelector('.side').addEventListener('keydown', (e) => {
    const i = TABS.indexOf(e.target.dataset?.page);
    if (i < 0) return;
    const n = TABS.length;
    const j = e.key === 'ArrowDown' ? (i + 1) % n : e.key === 'ArrowUp' ? (i + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (j >= 0) { e.preventDefault(); show(TABS[j], true); }
  });
  // Changing a shortcut on the Shortcuts page: the next key with Control, Option (Alt) or Command (Win) is the new one.
  const KEY_CODE = /^(Key[A-Z]|Digit\d|F\d{1,2}|Space|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash)$/;
  document.addEventListener('keydown', (e) => {
    const which = ui.rec;
    if (!which) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.key === 'Escape') { ui.rec = null; render(`rec-${which}`); return; }
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key) || !KEY_CODE.test(e.code)) return;
    const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Command'].filter(Boolean);
    if (!mods.some((x) => x !== 'Shift')) { note(state.os === 'mac' ? 'Maintiens aussi Contrôle, Option ou Commande.' : 'Maintiens aussi Ctrl ou Alt.', true); return; }
    ui.rec = null;
    act(`shortcut:${which}:${[...mods, e.code].join('+')}`);
    render(`rec-${which}`);
  }, true);
  // Radio groups: arrows move the choice, like the setup guide's.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented && tipFor) { e.preventDefault(); hideTip(); return; }
    if (e.key === 'Escape' && !e.defaultPrevented) { const was = ui.arm; if (ui.key) closeKey(); else if (disarm()) render(was ?? undefined); else hide(); return; }
    const tl = e.target.closest?.('[role="tablist"]');
    if (tl && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      const all = [...tl.querySelectorAll('[role="tab"]')], i = all.indexOf(e.target);
      all[(i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length]?.click();
      return;
    }
    const g = e.target.closest?.('[role="radiogroup"]');
    if (!g || !['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    const all = [...g.querySelectorAll('[role="radio"]')], i = all.indexOf(e.target);
    const next = all[(i + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length];
    next?.click();
    // Focus follows the choice (the group may be redrawn when the new state arrives).
    const k = next?.dataset.k;
    if (k) { next.focus(); setTimeout(() => document.querySelector(`[data-k="${CSS.escape(k)}"]`)?.focus(), 200); }
  });
  // The recent list's "2m ago" stays true while it's open.
  setInterval(() => { if (tab === 'home' && !document.hidden) render(); }, 30000);

  // Switching on and off. main.rs calls these as it shows the window and before it hides it. One listener, and it
  // only acts on the animation that's playing now: a close cut short (the window hides on the last frame, which
  // pauses it) must never finish later and blank the panel it just reopened.
  const body = $('frame');
  body.addEventListener('animationend', (e) => {
    if (e.target !== body) return;
    if (e.animationName === 'crt-on' && body.classList.contains('opening')) body.classList.remove('opening');
    else if (e.animationName === 'crt-off' && body.classList.contains('shutting')) { body.classList.remove('shutting'); body.classList.add('shut'); }
  });
  window.__panelOpen = (fromBottom = false) => {
    body.classList.remove('shut', 'shutting', 'opening');
    // Jarvis switches on with the panel, and waves if it's been a while.
    if (avatar) { avatar.kit.vanish(null, true); setTimeout(() => { avatar.appear(); if (Date.now() - seen.opened > 10 * 60e3) setTimeout(() => avatar.act('wave'), 500); seen.opened = Date.now(); }, REDUCED.matches ? 0 : 120); }
    body.classList.toggle('from-bottom', !!fromBottom);
    if (REDUCED.matches) return render(null, false);
    void body.offsetWidth;
    body.classList.add('opening');
    render(null, true);
  };
  window.__panelShut = () => {
    disarm(); ui.key = null; unarmQuit();
    body.classList.remove('opening');
    if (REDUCED.matches) { body.classList.add('shut'); return; }
    body.classList.add('shutting');
  };
  // A click anywhere else puts an armed Confirm back.
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest?.('#head-quit')) unarmQuit();
    if (ui.arm && !e.target.closest?.('.arm[aria-pressed="true"], .ibtn[aria-pressed="true"]')) {
      const text = document.querySelector('.pane .arm[aria-pressed="true"]');
      disarm(); calmIcons(); if (text) render(); // a tick or X goes back in place, so it can ease back
    }
  }, true);

  window.__panel = (m) => {
    if (m.kind === 'state') {
      const first = !state; state = m.state;
      if (ui.arm && !document.querySelector(`[data-k="${CSS.escape(ui.arm)}"]`)) ui.arm = null;
      render(null, first);
      if (m.state.tab) show(m.state.tab, true); // opened for a reason (asked with nothing signed in: the Model page)
    }
    else if (m.kind === 'note') note(m.text, m.bad, m.copy);
    else if (m.kind === 'brain') onBrain(m);
    else if (m.kind === 'copied' && m.which === 'problem') note(m.ok ? 'Détails de l’erreur copiés. Colle-les dans ton rapport.' : 'Impossible de copier les détails de l’erreur. Essaie « Enregistrer les diagnostics ».', !m.ok);
    else if (m.kind === 'copied') {
      if (!m.ok && state?.bind?.[m.which]) { ui.bindShown.add(m.which); render(`bind-${m.which}`); }
      note(m.ok ? 'Copié. Colle-le dans un nouveau raccourci personnalisé.' : 'Impossible de le copier. Sélectionne la commande et copie-la à la main.', !m.ok);
    }
  };
  send({ type: 'panel_open' });
  // The first show: the window was made hidden, so the switch-on is played here (main.rs's call may land
  // before this script has run).
  window.__panelOpen();

  // ---------------------------------------------------------------- browser preview
  function preview() {
    document.title = 'Jarvis panel (preview with sample data)';
    const at = Date.now(), q = new URLSearchParams(location.search);
    const CLAUDE_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
    const s = {
      version: '0.9.0', os: /Win/.test(navigator.platform) ? 'win' : 'mac',
      status: { state: 'ready', text: 'Ready' }, busy: false, canNew: true,
      model: { provider: 'anthropic', id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', providerLabel: 'Anthropic' },
      providers: [
        { id: 'anthropic', label: 'Anthropic', on: true, method: 'oauth', key: true, signedIn: true, models: [{ id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', levels: CLAUDE_LEVELS }, { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', levels: CLAUDE_LEVELS }] },
        { id: 'openai', label: 'OpenAI', on: false, method: 'oauth', key: true, models: [] },
        { id: 'gemini', label: 'Gemini', on: true, method: 'key', key: true, keySaved: true, models: [{ id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', levels: ['high'] }] },
        { id: 'moonshot', label: 'Kimi (Moonshot)', on: false, method: 'key', models: [], kinds: [
          { id: 'kimi-code', label: 'Kimi Code', billing: 'Uses your Kimi Code plan. Create the key in the Kimi Code Console.' },
          { id: 'moonshot', label: 'Moonshot', billing: 'Pay-per-token from platform.moonshot.ai.' }] },
        { id: 'local', label: 'Local models', on: q.has('local'), method: 'local', models: q.has('local') ? [{ id: 'local/ollama/qwen3-vl:8b', name: 'qwen3-vl:8b (Ollama)', levels: [] }] : [] },
        ...['xAI', 'GLM (Z.ai)', 'MiniMax', 'Xiaomi', 'DeepSeek', 'Sakana', 'OpenRouter', 'Hugging Face'].map((label) => ({ id: label.toLowerCase().replace(/\W/g, ''), label, on: false, method: 'key', models: [] })),
      ],
      // ?local: Ollama connected, LM Studio not running, and an added server whose models can't see images.
      localServers: [
        { id: 'ollama', label: 'Ollama', custom: false, baseUrl: null, on: q.has('local'), note: '' },
        { id: 'lmstudio', label: 'LM Studio', custom: false, baseUrl: null, on: q.has('local'), note: q.has('local') ? "LM Studio isn't running." : '' },
        ...(q.has('local') ? [{ id: 'gpu-box', label: 'GPU box', custom: true, baseUrl: 'http://192.168.1.40:8000/v1', on: true, note: 'None marked as seeing images. Re-add to change.' }] : []),
      ],
      loggingIn: null,
      recent: [
        { at: at - 20e3, kind: 'did', text: 'Saved to memory' },
        { at: at - 25e3, kind: 'did', text: 'Searched the web' },
        { at: at - 30e3, kind: 'ask', text: "what's a good name for the new release?" },
        { at: at - 9 * 60e3, kind: 'bad', text: "Couldn't finish: read budget.xlsx" },
        { at: at - 9.2 * 60e3, kind: 'did', text: 'Looked at your screen' },
        { at: at - 9.4 * 60e3, kind: 'ask', text: 'what does this error mean' },
      ],
      usage: { requests: 14, tokens: 31240 },
      facts: [{ id: 'f1', text: 'Prefers short answers in the morning' }, { id: 'f2', text: 'Working on the Jarvis 1.0 launch, due end of month' }, { id: 'f3', text: 'Has a cat called Miso' }],
      commitments: [{ id: 'c1', text: 'Send the launch email', when: 'Fri 7 Nov, 10:00', overdue: false }, { id: 'c2', text: 'Book the dentist', when: 'Mon 3 Nov, 09:00', overdue: true }],
      jobs: [{ id: 'j1a2b3c', title: 'Tech news', paused: false, next: 'Thu 6 Nov, 08:00', repeat: 'weekdays', last: 'Last: Summed up 6 stories on AI chips and a Mac update', bad: false },
        { id: 'j4d5e6f', title: 'Tidy Downloads', paused: true, next: 'Paused', repeat: 'Fri', last: "Didn't run: Allow File Edits & Commands is off", bad: true }],
      skills: [{ slug: 'export-figma-frames', name: 'Export Figma frames', description: 'When they want frames out of Figma as PNGs at 2x.' },
        { slug: 'weekly-invoice', name: 'Weekly invoice', description: 'When making the Friday invoice in Numbers from the hours sheet.' }], learnSkills: true,
      connections: [{ name: 'linear', remote: true, where: 'https://mcp.linear.app/mcp', enabled: true, state: 'connected', toolCount: 23, error: null },
        { name: 'notion', remote: true, where: 'https://mcp.notion.com/mcp', enabled: true, state: 'needs-login', toolCount: 0, error: 'Requires login.' },
        { name: 'everything', remote: false, where: 'npx -y @modelcontextprotocol/server-everything', enabled: true, state: 'error', toolCount: 0, error: 'spawn npx ENOENT' },
        { name: 'files', remote: false, where: 'npx -y @modelcontextprotocol/server-filesystem ~/Desktop', enabled: false, state: 'off', toolCount: 0, error: null }],
      name: 'JARVIS', look: 'jarvis', looks: [['jarvis', 'JARVIS'], ['glayos', 'GlayOS'], ['ultren', 'Ultren'], ['sarah', 'Sarah'], ['adrian', 'Adrian'], ['rita', 'Rita X']],
      // ?nolive: a computer that can't run Live, with Live saved.
      liveOk: !q.has('nolive'), liveSaved: q.has('nolive'),
      size: 'default', sizes: [['default', 'Default'], ['small', 'Small'], ['cursor', 'Cursor']],
      replies: 'voice', fishKey: true, fishModel: 'drama-3', fishFree: false,
      // ?voiceproblem: the voice failed on the last reply.
      voiceProblem: q.has('voiceproblem') ? "Ma voix ne marche pas pour le moment : Gemini limite les demandes (l’offre gratuite est peut-être épuisée). Je réponds par écrit." : null,
      // ?tts=gemini: Gemini as the voice, its key saved.
      tts: new URLSearchParams(location.search).get('tts') === 'gemini' ? 'gemini' : 'fish', geminiKey: new URLSearchParams(location.search).get('tts') === 'gemini', geminiVoice: 'Kore',
      geminiVoices: [['Zephyr', 'Bright'], ['Puck', 'Upbeat'], ['Charon', 'Informative'], ['Kore', 'Firm']].map(([id, style]) => ({ id, style })),
      // &shared: speaking with the AI's Gemini key, none saved for the voice.
      geminiShared: new URLSearchParams(location.search).has('shared'), geminiModel: 'gemini-3.8-flash-lite-tts',
      geminiModels: [{ id: 'gemini-3.8-flash-lite-tts', name: 'Flash Lite', per10s: 0.0015 }, { id: 'gemini-3.8-flash-tts', name: 'Flash', per10s: 0.00225 }],
      fishModels: [{ id: 'drama-3', name: 'Drama 3', perM: 50, promo: { perM: 10, until: '2026-12-01T08:00:00Z' } }, { id: 's2.1-pro', name: 'S2.1 Pro', perM: 15 }],
      // Hybrid models: a job on a model picked here (the sidecar sends these; active is the one a heavy job is on right now).
      hybrid: { on: true, jobs: [
        { kind: 'code', label: 'Coding and commands', value: '' },
        { kind: 'computer', label: 'Computer use', value: 'anthropic:claude-sonnet-5' },
        { kind: 'web', label: 'Web research', value: '' },
        { kind: 'draw', label: 'Drawing', value: '' },
        { kind: 'agents', label: 'Background agents', value: '' } ], active: '' },
      // Subagents: Scout has its own model, Builder follows hybrid's coding model (none set here, so it is off the crew).
      subagents: { on: true, delegate: 'auto', crew: [
        { id: 'scout', label: 'Scout', hint: 'Web research.', value: 'gemini:gemini-3.8-flash', via: 'own', uses: 'gemini:gemini-3.8-flash' },
        { id: 'builder', label: 'Builder', hint: 'Code, pages and scripts.', value: '', via: 'hybrid', uses: 'anthropic:claude-sonnet-5' },
        { id: 'writer', label: 'Writer', hint: 'Documents, slides and copy.', value: '', via: '', uses: '' } ] },
      // If a limit is reached: backups 1 and 2 (the Gemini model is free while Claude is at its limit, so it's in use).
      fallbacks: { on: true, slots: ['gemini:gemini-3.8-flash', ''], limited: [{ label: 'Claude', until: at + 40 * 60e3 }], using: 'gemini:gemini-3.8-flash' },
      // Effort per slot: '' is automatic (low); computer use is set to High, and backup 1 (Gemini, which only thinks at High) too.
      efforts: { default: '', computer: 'high', code: '', agents: '', draw: '', web: '', backup1: 'high', backup2: '' },
      voice: { on: true, keys: '⌃⌥', ready: true, mac: true, lang: 'auto', langOnline: null, studioSpeak: 'short', mute: true, autoListen: q.has('listen'), listenEvery: false, listenSecs: 8, listenChoices: [3, 5, 8, 10, 15], mics: [{ id: 'BuiltIn', name: 'MacBook Pro Microphone' }, { id: 'airpods', name: 'AirPods Pro' }], mic: '', micAuto: 'MacBook Pro Microphone', wake: !q.has('nowake'), wakeWord: false, wakeName: 'Jarvis', download: null }, askKeys: '⌥⌘', brief: { on: true, todoist: false, canTodoist: true }, focus: { until: null, task: '', list: ['YouTube', 'Reddit', 'X', 'Steam', 'Netflix'], custom: false }, sync: { dir: '', at: null, error: null, paused: false }, secondBrain: { saved: null, using: null, missing: false, found: [], home: '/Users/you' }, shortcuts: { talk: { value: 'control+option', pairs: [['control+option', 'Control+Option'], ['option+command', 'Option+Command'], ['control+command', 'Control+Command'], ['control+shift', 'Control+Shift'], ['option+shift', 'Option+Shift']] }, keys: [{ id: 'summon', words: 'Control+Option+S' }, { id: 'snap', words: 'Control+Option+A' }, { id: 'list', words: 'Control+Option+L' }] }, writeKeys: { value: 'option+command', pairs: [['option+command', 'Option+Command'], ['control+command', 'Control+Command'], ['control+shift', 'Control+Shift'], ['option+shift', 'Option+Shift']] },
      sound: true, remote: { mode: 'off', url: '', error: '', until: 0 }, notch: q.has('notch') || q.has('capsule') ? 'drop' : null, notchReal: q.has('notch'), actions: false, skipAllow: false, login: { on: true },
      update: { available: new URLSearchParams(location.search).has('update') && new URLSearchParams(location.search).get('update') !== 'failed' ? '0.9.1' : null, installing: false, checking: false, result: null },
      intro: false,
    };
    if (q.has('busy')) Object.assign(s, { busy: true, status: { state: 'busy', text: 'Reading notes.md' } });
    if (q.has('empty')) Object.assign(s, { recent: [], facts: [], commitments: [], jobs: [], skills: [], connections: [], usage: null });
    if (q.has('many')) {
      const things = ['Prefers short answers', 'Drinks oat flat whites', 'Works late on Thursdays', 'Has a cat called Miso', 'Training for a 10k in March', 'Learning Japanese', 'Uses Figma for design', 'Ships on Fridays', 'Allergic to peanuts', 'Sister is called Ana'];
      s.facts = Array.from({ length: 100 }, (_, i) => ({ id: `f${i}`, text: `${things[i % things.length]}${i >= things.length ? ` (${Math.floor(i / things.length) + 1})` : ''}` }));
      s.commitments = Array.from({ length: 14 }, (_, i) => ({ id: `c${i}`, text: `Follow up on item ${i + 1}`, when: 'Fri 7 Nov, 10:00', overdue: i < 2 }));
      s.recent = Array.from({ length: 30 }, (_, i) => ({ ...s.recent[i % s.recent.length], at: at - i * 70e3 }));
    }
    // ?problem: an error was shown earlier (General's Help gets Copy last error). ?note=bad: a failed save, with Copy details.
    // ?update=failed: the last check for updates failed (the button's tooltip says why).
    if (q.has('problem') || q.get('note') === 'bad') s.problem = { code: 'E30', at };
    if (q.get('note') === 'bad') setTimeout(() => window.__panel({ kind: 'note', text: "That key didn't save (E30). Try again.", bad: true, copy: true }), 400);
    if (q.get('update') === 'failed') s.update.result = { ok: false, error: "Couldn't check for updates. Check your internet." };
    if (q.has('checking')) s.update.checking = true;
    // ?studio: VoiceStudio is the voice provider (?studio=off: it isn't running; ?studio=engine: its engine isn't ready; ?studio=empty: no saved voices).
    const STUDIO = {
      on: { ok: true, engine: 'OmniVoice', voices: [{ id: 'a642d572', name: 'Ben' }, { id: 'fa08aff1', name: 'British · Female · Young Adult · High' }], voice: 'fa08aff1' },
      empty: { ok: true, engine: 'KittenTTS', voices: [], voice: null },
      off: { ok: false, reason: 'offline', message: 'Run VoiceStudio first.' },
      engine: { ok: false, reason: 'engine', message: "VoiceStudio's voice engine isn't ready (CosyVoice): not installed. Pick or install an engine in VoiceStudio, then press Check again." },
    };
    if (q.has('studio')) Object.assign(s, { tts: 'voicestudio', studio: STUDIO[q.get('studio')] ?? STUDIO.on });
    if (q.has('uptodate')) s.update.result = { ok: true, at: Date.now() + 60e3 };
    // ?v=0.1.36&from=0.1.35: What's new as it looks just after updating from one version to the other.
    if (q.get('v')) s.version = q.get('v');
    if (q.get('from')) s.whatsNewFrom = q.get('from');
    if (q.get('tab')) setTimeout(() => { if (q.get('mtab')) ui.mtab = q.get('mtab'); if (q.get('atab')) ui.tabs.abilities = q.get('atab'); show(q.get('tab')); }, 0);
    setTimeout(() => window.__panel({ kind: 'state', state: s }), 0);
    return async (cmd, args) => {
      if (cmd === 'pick_folder') return '/Users/you/Documents/Notes';
      if (cmd !== 'sidecar_send') return null;
      console.log('[preview] would send', JSON.stringify(args.msg));
      // A look change comes back as new state, as from the sidecar, so Jarvis's reaction can be seen.
      if (args.msg?.type === 'copy_problem') setTimeout(() => window.__panel({ kind: 'copied', which: 'problem', ok: q.get('copy') !== 'fail' }), 150);
      const id = args.msg?.id ?? '';
      if (id.startsWith('size:')) { s.size = id.slice(5); setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (id.startsWith('tts:')) { s.tts = id.slice(4); s.studio = s.tts === 'voicestudio' ? STUDIO[q.get('studio')] ?? STUDIO.on : null; setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (id.startsWith('studiovoice:') && s.studio) { s.studio.voice = id.slice(12) === 'default' ? null : id.slice(12); setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (id === 'secondbrainclear') { s.secondBrain = { saved: null, using: null, missing: false, found: [] }; setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      // The Second brain page's checks and saves, answered with sample results (everything there, or to be made).
      const sbm = args.msg;
      if (sbm?.type === 'secondbrain' && sbm.op === 'check') {
        const status = Object.fromEntries(Object.entries(sbm.form).map(([k, v]) => [k, v ? { path: v, status: sbm.mode === 'create' ? 'will create' : 'found' } : { path: '', status: 'unset' }]));
        const r = sbm.form.root, found = r && sbm.mode !== 'create' ? { raw: `${r}/_raw`, context: `${r}/_context`, research: '', projects: `${r}/projects`, agents: `${r}/.agents` } : {};
        setTimeout(() => window.__panel({ kind: 'brain', op: 'check', seq: sbm.seq, status, found }), 80);
      }
      if (sbm?.type === 'secondbrain' && (sbm.op === 'save' || sbm.op === 'create')) {
        s.secondBrain = { saved: { ...sbm.form }, using: { ...sbm.form }, missing: false, found: ['raw', 'context (wiki)', 'projects', 'skills'] };
        setTimeout(() => window.__panel({ kind: 'state', state: s }), 120);
      }
      // General's switches and the voice mode, so the presets and Voix can be tried here.
      const flip = { actions: 'actions', skipallow: 'skipAllow', learnskills: 'learnSkills', terminal: 'terminal', sound: 'sound', gamemode: 'gameMode' }[id];
      if (flip) { s[flip] = !s[flip]; setTimeout(() => window.__panel({ kind: 'state', state: s }), 60); }
      if (id.startsWith('voicemode_')) { s.voiceMode = id.slice(10); setTimeout(() => window.__panel({ kind: 'state', state: s }), 60); }
      if (id === 'lite') { s.lite = !s.lite; setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (id === 'hybrid') { s.hybrid.on = !s.hybrid.on; setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (id === 'backups') { s.fallbacks.on = !s.fallbacks.on; setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (id.startsWith('effort_')) { const at = id.indexOf(':'); s.efforts[id.slice(7, at)] = id.slice(at + 1); setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (s.voice && ['autolisten', 'listenevery'].includes(id)) { const k = id === 'autolisten' ? 'autoListen' : 'listenEvery'; s.voice[k] = !s.voice[k]; setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (s.voice && id.startsWith('speechlang:')) { s.voice.lang = id.slice(11); s.voice.langOnline = ['ar-SA', 'he-IL'].includes(s.voice.lang) ? true : null; setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (s.voice && id.startsWith('listensecs:')) { s.voice.listenSecs = Number(id.slice(11)); setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      // Removing a row (a skill, connection, job, fact or commitment) comes back as new state, as from the sidecar.
      const gone = [[/^skill:forget:(.+)$/, 'skills', (x, v) => x.slug === v], [/^mcp:remove:(.+)$/, 'connections', (x, v) => x.name === v], [/^job:remove:(.+)$/, 'jobs', (x, v) => x.id === v],
        [/^forget:(.+)$/, 'facts', (x, v) => x.id === v], [/^(?:done|drop):(.+)$/, 'commitments', (x, v) => x.id === v]].find(([re]) => re.test(id));
      if (gone) { const v = id.match(gone[0])[1]; s[gone[1]] = s[gone[1]].filter((x) => !gone[2](x, v)); setTimeout(() => window.__panel({ kind: 'state', state: s }), Number(q.get('lag') ?? 120)); }
      if (id.startsWith('look:')) { s.look = id.slice(5); s.name = s.looks.find(([v]) => v === s.look)?.[1] ?? s.name; setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      return null;
    };
  }
})();
