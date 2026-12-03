// This function is serialized by scripting.executeScript; keep all dependencies inside it.
export function pageOperation(tool, args, expectedURL, expiresAt, phase) {
  if (!Number.isFinite(expiresAt) || Date.now() >= expiresAt) throw new Error('Request deadline expired before page operation.');
  if (location.href !== expectedURL) throw new Error('Page changed before operation; read the page again.');
  const visible = (node) => node.isConnected && node.getClientRects().length > 0 &&
    getComputedStyle(node).visibility !== 'hidden' && getComputedStyle(node).display !== 'none';
  const redact = (text) => text.replace(/https?:\/\/[^\s<>"']+/g, (raw) => {
    try {
      const url = new URL(raw);
      url.username = ''; url.password = ''; url.hash = '';
      for (const name of [...url.searchParams.keys()]) url.searchParams.set(name, '[redacted]');
      return url.href;
    } catch { return '[URL]'; }
  });
  function feedback(target, clicked = false) {
    // Visual feedback must never prevent the requested page operation.
    try {
      let overlay = globalThis.__billyFeedback;
      if (!overlay?.host.isConnected) {
        const host = document.createElement('div');
        host.setAttribute('aria-hidden', 'true');
        host.setAttribute('inert', '');
        host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;box-shadow:inset 0 0 0 3px #facc15!important;';
        const shadow = host.attachShadow({ mode: 'closed' });
        const border = document.createElement('div');
        border.style.cssText = 'position:fixed;inset:0;box-shadow:inset 0 0 22px #facc15cc,inset 0 0 44px #facc1580,inset 0 0 66px #facc1540;pointer-events:none;';
        const cursor = document.createElement('div');
        cursor.style.cssText = 'position:fixed;left:0;top:0;width:22px;height:28px;filter:drop-shadow(0 1px 2px #0005);will-change:transform;pointer-events:none;display:none;';
        const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        arrow.setAttribute('width', '22');
        arrow.setAttribute('height', '28');
        arrow.setAttribute('viewBox', '0 0 22 28');
        const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        shape.setAttribute('d', 'M2 2 L19 15 L11 16 L7 24 Z');
        shape.setAttribute('fill', '#facc15');
        shape.setAttribute('stroke', 'white');
        shape.setAttribute('stroke-width', '1.5');
        shape.setAttribute('stroke-linejoin', 'round');
        arrow.append(shape);
        cursor.append(arrow);
        shadow.append(border, cursor);
        document.documentElement.append(host);
        overlay = { host, shadow, border, cursor, x: 24, y: 24, animations: [] };
        globalThis.__billyFeedback = overlay;
      }
      clearTimeout(overlay.timer);
      overlay.timer = setTimeout(() => {
        overlay.host.remove();
        if (globalThis.__billyFeedback === overlay) delete globalThis.__billyFeedback;
      }, 15000);
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!reduced && !overlay.pulse) overlay.pulse = overlay.border.animate([
        { opacity: 0.6 }, { opacity: 1 }, { opacity: 0.6 },
      ], { duration: 2000, easing: 'ease-in-out', iterations: Infinity });
      let duration = 0;
      if (target) {
        for (const animation of overlay.animations) animation.cancel();
        overlay.animations = [];
        overlay.ring?.remove();
        target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        const rect = target.getBoundingClientRect();
        const x = Math.max(0, Math.min(innerWidth - 22, rect.left + rect.width / 2));
        const y = Math.max(0, Math.min(innerHeight - 28, rect.top + rect.height / 2));
        const from = `translate(${overlay.x}px, ${overlay.y}px)`;
        const distance = Math.hypot(x - overlay.x, y - overlay.y);
        duration = reduced ? 0 : Math.min(450, 180 + distance * 0.3);
        const middle = `translate(${(overlay.x + x) / 2}px, ${(overlay.y + y) / 2 - Math.min(24, distance * 0.06)}px)`;
        const to = `translate(${x}px, ${y}px)`;
        overlay.cursor.style.display = 'block';
        overlay.cursor.style.transform = to;
        if (!reduced) overlay.animations.push(overlay.cursor.animate([
          { transform: from }, { transform: middle }, { transform: to },
        ], { duration, easing: 'ease-in-out' }));
        overlay.x = x; overlay.y = y;
        if (clicked) {
          const ring = document.createElement('div');
          ring.style.cssText = `position:fixed;left:${x - 18}px;top:${y - 18}px;width:36px;height:36px;border:3px solid #facc15;border-radius:50%;background:#facc154d;box-sizing:border-box;pointer-events:none;`;
          overlay.shadow.append(ring);
          overlay.ring = ring;
          if (!reduced) overlay.animations.push(ring.animate([
            { transform: 'scale(.3)', opacity: 1 }, { transform: 'scale(1.6)', opacity: 0 },
          ], { duration: 650, delay: duration, fill: 'both' }));
        }
      }
      return duration + (clicked && !reduced ? 120 : 0);
    } catch { return 0; /* Sites may disallow overlays; browser actions still work. */ }
  }
  function selected(selector) {
    if (typeof selector !== 'string' || !selector || selector.length > 1000) throw new Error('selector must contain at most 1000 characters.');
    return document.querySelector(selector);
  }
  if (phase === 'prepare') {
    const state = globalThis.__codexChromeRefs;
    const node = tool === 'key' ? document.activeElement : args.selector ? selected(args.selector) : state?.url === location.href ? state.refs.get(args.ref) : null;
    if (!node || !visible(node) || node.closest('[hidden],[inert]')) throw new Error('Stale or hidden element reference; read the page again.');
    if (node.disabled) throw new Error('Element is disabled.');
    const delay = feedback(node, tool === 'click');
    // Only animate here. The worker rechecks cancellation and navigation before dispatching the mutation.
    return new Promise(resolve => setTimeout(() => resolve({ prepared: true }), delay));
  }
  if (tool === 'inspect_dom' || tool === 'computed_styles') {
    if (typeof args.selector !== 'string' || !args.selector || args.selector.length > 1000) throw new Error('selector must be a CSS selector of at most 1000 characters.');
    const node = document.querySelector(args.selector);
    if (!node) throw new Error('No element matches the selector.');
    if (tool === 'computed_styles') {
      const properties = args.properties ?? ['display', 'visibility', 'color', 'background-color', 'font-size', 'font-family', 'width', 'height', 'margin', 'padding'];
      if (!Array.isArray(properties) || properties.length > 40 || properties.some(name => typeof name !== 'string' || !/^(--)?[a-zA-Z][a-zA-Z0-9-]*$/.test(name) || name.length > 100)) throw new Error('properties must contain up to 40 CSS property names.');
      const styles = getComputedStyle(node);
      return { styles: Object.fromEntries(properties.map(name => [name, styles.getPropertyValue(name).slice(0, 1000)])) };
    }
    const clone = node.cloneNode(true);
    for (const element of [clone, ...clone.querySelectorAll('input,textarea')]) {
      if (element.matches('input')) element.removeAttribute('value');
      if (element.matches('textarea')) element.textContent = '';
    }
    const html = clone.outerHTML;
    return { html: html.slice(0, 50000), truncated: html.length > 50000, note: 'Input value attributes and textarea contents removed; other HTML may contain sensitive data.' };
  }
  if (tool === 'read_page') {
    const token = (crypto.randomUUID?.() || [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join(''));
    const refs = new Map();
    globalThis.__codexChromeRefs = { token, refs, url: location.href };
    const elements = [];
    for (const node of document.querySelectorAll('a[href],button,input,textarea,select,[role="button"],[contenteditable="true"]')) {
      if (!visible(node) || node.closest('[hidden],[inert]')) continue;
      const ref = `${token}:${refs.size + 1}`;
      refs.set(ref, node);
      // Input values (including password values) never enter the observation.
      elements.push({ ref, tag: node.tagName.toLowerCase(), type: node.getAttribute('type') || undefined,
        label: redact((node.getAttribute('aria-label') || node.getAttribute('placeholder') ||
          (node.matches('input,textarea,select,[contenteditable]') ? '' : node.innerText) || '').slice(0, 300)) });
      if (elements.length >= 500) break;
    }
    let text = '';
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    let node;
    let visited = 0;
    while ((node = walker.nextNode()) && visited++ < 100000 && text.length < 50000) {
      const parent = node.parentElement;
      if (!parent || parent.closest('script,style,noscript,textarea,input,select,[contenteditable],[hidden],[inert]') || !visible(parent)) continue;
      const value = node.textContent.trim();
      if (value) text += value + '\n';
    }
    feedback();
    return { text: redact(text).slice(0, 50000), elements, truncated: text.length >= 50000 || visited >= 100000 };
  }
  if (tool === 'click' || tool === 'fill') {
    const state = globalThis.__codexChromeRefs;
    const node = args.selector ? selected(args.selector) : state?.url === location.href ? state.refs.get(args.ref) : null;
    if (!node || !visible(node) || node.closest('[hidden],[inert]')) throw new Error('Stale or hidden element reference; read the page again.');
    if (node.disabled) throw new Error('Element is disabled.');
    if (tool === 'click') {
      if (phase !== 'execute') feedback(node, true);
      node.click();
      return { clicked: true };
    }
    if (typeof args.value !== 'string' || args.value.length > 100000) throw new Error('fill requires a string value of at most 100000 characters.');
    if (node.readOnly) throw new Error('Element is read-only.');
    if (node.matches('input,textarea')) {
      if (node.matches('input[type="file"],input[type="checkbox"],input[type="radio"],input[type="button"],input[type="submit"],input[type="reset"],input[type="image"],input[type="hidden"]')) throw new Error('This input type does not support fill.');
      const prototype = node.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(node, args.value);
    } else if (node.matches('select')) {
      if (![...node.options].some(option => option.value === args.value)) throw new Error('Select option does not exist.');
      node.value = args.value;
    } else if (node.isContentEditable) node.textContent = args.value;
    else throw new Error('Element does not support fill.');
    if (phase !== 'execute') feedback(node);
    node.focus();
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
    return { filled: true };
  }
  if (tool === 'key') {
    const keys = ['Enter', 'Escape', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace', 'Delete', 'Home', 'End'];
    if (!keys.includes(args.key)) throw new Error('Unsupported key.');
    const node = document.activeElement;
    if (!node || !visible(node)) throw new Error('No visible focused element.');
    if (phase !== 'execute') feedback(node);
    if (args.key === 'Enter' && node.form && node.tagName !== 'TEXTAREA') {
      node.form.requestSubmit();
      return { dispatched: true, method: 'requestSubmit' };
    }
    // shortcut: synthetic keys do not invoke native editing or Tab focus, use fill or click instead.
    node.dispatchEvent(new KeyboardEvent('keydown', { key: args.key, bubbles: true, cancelable: true }));
    node.dispatchEvent(new KeyboardEvent('keyup', { key: args.key, bubbles: true }));
    return { dispatched: true, method: 'synthetic', limitation: 'Untrusted events do not perform native typing, deletion, or Tab focus changes.' };
  }
  throw new Error('Unsupported page operation.');
}
