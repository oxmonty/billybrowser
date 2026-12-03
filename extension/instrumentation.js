// Serialized into Chrome's isolated world; dependencies must remain inside this function.
export async function instrumentationOperation(tool, args, expectedURL, expiresAt) {
  const fail = (code, message) => { throw new Error(`${code}: ${message}`); };
  const check = () => {
    if (!Number.isFinite(expiresAt) || Date.now() >= expiresAt) fail('REQUEST_TIMEOUT', 'Request expired.');
    if (location.href !== expectedURL) fail('PAGE_CHANGED', 'Page changed during inspection.');
  };
  check();
  const bounded = (value, fallback, low, high) => {
    value ??= fallback;
    if (!Number.isInteger(value) || value < low || value > high) fail('INVALID_ARGUMENT', `Expected an integer from ${low} to ${high}.`);
    return value;
  };
  const safeURL = value => {
    try { const url = new URL(value, location.href); if (!['http:', 'https:'].includes(url.protocol)) return ''; url.username = ''; url.password = ''; url.hash = ''; for (const key of [...url.searchParams.keys()]) url.searchParams.set(key, '[redacted]'); return url.href.length <= 4096 ? url.href : ''; } catch { return ''; }
  };
  const select = selector => {
    if (typeof selector !== 'string' || !selector || selector.length > 1000) fail('INVALID_ARGUMENT', 'A selector of at most 1000 characters is required.');
    try { return document.querySelector(selector); } catch { return fail('INVALID_ARGUMENT', 'Invalid CSS selector.'); }
  };
  const sensitive = node => node?.closest?.('input,textarea,select,[contenteditable]');
  const selectorFor = node => {
    if (!node?.tagName) return null;
    if (node.id && node.id.length <= 300) return '#' + CSS.escape(node.id);
    const label = node.getAttribute('aria-label');
    if (label && label.length <= 300) return `[aria-label=${JSON.stringify(label)}]`;
    const parts = [];
    while (node?.tagName && parts.length < 6) {
      const tag = node.tagName.toLowerCase();
      const siblings = node.parentElement ? [...node.parentElement.children].filter(s => s.tagName === node.tagName) : [];
      parts.unshift(tag + (siblings.length > 1 ? `:nth-of-type(${siblings.indexOf(node) + 1})` : ''));
      node = node.parentElement;
    }
    return parts.join(' > ');
  };
  const cleanClone = (node, visibleOnly = false) => {
    if (node.querySelectorAll('*').length > 10000) fail('CAPTURE_LIMIT_EXCEEDED', 'DOM region exceeds 10000 elements; select a smaller region.');
    const clone = node.cloneNode(true);
    const originals = [node, ...node.querySelectorAll('*')];
    const copies = [clone, ...clone.querySelectorAll('*')];
    for (let index = 0; index < copies.length; index++) {
      const el = copies[index];
      const style = visibleOnly ? getComputedStyle(originals[index]) : null;
      if (style && (style.display === 'none' || style.visibility === 'hidden' || style.contentVisibility === 'hidden')) { if (el === clone) el.textContent = ''; else el.remove(); continue; }
      if (el.matches('script,style,noscript,iframe,object,embed,input,textarea,select,[contenteditable],[hidden],[aria-hidden="true"]')) { if (el === clone) { clone.textContent = ''; for (const attr of [...clone.attributes]) clone.removeAttribute(attr.name); } else el.remove(); continue; }
      for (const attr of [...el.attributes]) {
        if (attr.name.startsWith('on') || ['value', 'srcdoc', 'nonce', 'integrity'].includes(attr.name)) el.removeAttribute(attr.name);
        if (['href', 'src', 'action'].includes(attr.name)) el.setAttribute(attr.name, safeURL(attr.value));
        if (attr.name === 'srcset') el.removeAttribute(attr.name);
      }
    }
    return clone;
  };
  const properties = ['display', 'position', 'width', 'height', 'top', 'left', 'gap', 'padding', 'margin', 'align-items', 'justify-content', 'font-family', 'font-size', 'font-weight', 'line-height', 'color', 'background-color', 'border', 'border-radius', 'box-shadow', 'transform', 'opacity'];
  const describe = (node, limit = 1000) => {
    const style = getComputedStyle(node), rect = node.getBoundingClientRect();
    return { selector: selectorFor(node), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, styles: Object.fromEntries(properties.map(key => [key, style.getPropertyValue(key).slice(0, limit)])) };
  };
  if (tool === 'read_article') {
    if (args.format !== undefined && !['markdown', 'json'].includes(args.format)) fail('INVALID_ARGUMENT', 'format must be markdown or json.');
    if (args.fallback !== undefined && typeof args.fallback !== 'boolean') fail('INVALID_ARGUMENT', 'fallback must be boolean.');
    const root = args.selector ? select(args.selector) : document.querySelector('article,[role="article"],main,[role="main"]') || document.body;
    if (!root) return { title: document.title, originalUrl: safeURL(location.href), sourceUrl: safeURL(location.href), sourceType: 'original', status: 'unavailable', wordCount: 0, warnings: ['No article or main-content region was found.'], content: '', errorCode: 'ARTICLE_INCOMPLETE' };
    const visibleRoot = cleanClone(root, true);
    for (const node of visibleRoot.querySelectorAll('nav,aside,footer,form,button,[role="navigation"],.advertisement,.ad,.social-share')) node.remove();
    let clone = visibleRoot, extracted = null;
    if (!args.selector && typeof Readability !== 'undefined') {
      const copy = document.implementation.createHTMLDocument(document.title);
      copy.body.replaceWith(copy.importNode(cleanClone(document.body, true), true));
      extracted = new Readability(copy, { maxElemsToParse: 10000, disableJSONLD: true, serializer: node => node }).parse();
      if (extracted?.content) clone = extracted.content;
    }
    for (const node of clone.querySelectorAll('nav,aside,footer,header,form,button,[role="navigation"],.advertisement,.ad,.social-share')) node.remove();
    let budget = 100000;
    const markdown = node => {
      if (budget-- <= 0) return '';
      if (node.nodeType === 3) return node.textContent.replace(/\s+/g, ' ');
      if (node.nodeType !== 1) return '';
      const tag = node.tagName.toLowerCase();
      const text = [...node.childNodes].map(markdown).join('');
      if (/^h[1-6]$/.test(tag)) return `\n\n${'#'.repeat(Number(tag[1]))} ${text.trim()}\n\n`;
      if (tag === 'a') { const href = safeURL(node.getAttribute('href')); return href ? `[${text.trim()}](${href.replace(/\)/g, '%29')})` : text; }
      if (tag === 'img') { const src = safeURL(node.getAttribute('src')); return src && node.getAttribute('alt') ? `\n![${node.getAttribute('alt').replace(/[\[\]]/g, '')}](${src.replace(/\)/g, '%29')})\n` : ''; }
      if (tag === 'blockquote') return '\n\n' + text.trim().split('\n').map(line => '> ' + line).join('\n') + '\n\n';
      if (tag === 'li') return '\n- ' + text.trim();
      if (['p', 'div', 'section', 'ul', 'ol', 'pre'].includes(tag)) return '\n\n' + text.trim() + '\n\n';
      if (tag === 'br') return '\n';
      if (tag === 'strong' || tag === 'b') return `**${text}**`;
      if (tag === 'em' || tag === 'i') return `*${text}*`;
      return text;
    };
    const raw = markdown(clone).replace(/\n{3,}/g, '\n\n').trim();
    const content = raw.slice(0, 200000);
    const wordCount = content.split(/\s+/).filter(Boolean).length;
    const patterns = args.paywallPatterns ?? ['subscribe to continue', 'sign in to read', 'this article is for subscribers', 'continue reading with a subscription', 'you have reached your article limit', 'unlock this article'];
    if (!Array.isArray(patterns) || patterns.length > 50 || patterns.some(p => typeof p !== 'string' || !p || p.length > 200)) fail('INVALID_ARGUMENT', 'paywallPatterns must contain up to 50 short strings.');
    const auditText = visibleRoot.textContent.toLowerCase();
    const paywall = patterns.some(p => content.toLowerCase().includes(p.toLowerCase()) || (root !== document.body && auditText.includes(p.toLowerCase())));
    const preview = /(?:continue reading|read the full (?:story|article)|\.{3}|…)\s*$/i.test(content);
    const warnings = [];
    if (wordCount < 250) warnings.push('Short extraction; this may be a legitimate short article or an incomplete preview.');
    if (paywall) warnings.push('Subscription or sign-in language occurs inside the article region.');
    if (preview) warnings.push('The article appears to end with a preview or continuation marker.');
    if (raw.length > content.length || budget <= 0) warnings.push('Extraction was truncated at its safety limit.');
    if (args.fallback) warnings.push('External fallback requires a separately approved source; no credentials were forwarded and no archive snapshot was created.');
    const meta = name => document.querySelector(`meta[name="${name}"],meta[property="${name}"]`)?.content?.slice(0, 2000) || null;
    const status = !wordCount ? 'unavailable' : paywall ? 'paywalled' : preview || raw.length > content.length || budget <= 0 ? 'partial' : wordCount < 250 ? 'uncertain' : 'complete';
    const alternatives = [...document.querySelectorAll('link[rel="canonical"],link[rel="alternate"]')].map(n => safeURL(n.href)).filter(Boolean).slice(0, 10);
    return { title: (meta('og:title') || extracted?.title || root.querySelector('h1')?.textContent?.trim() || document.title).slice(0, 2000), author: (meta('author') || extracted?.byline || '').slice(0, 2000) || null, publishedAt: (meta('article:published_time') || extracted?.publishedTime || root.querySelector('time[datetime]')?.getAttribute('datetime') || '').slice(0, 100) || null, originalUrl: safeURL(location.href), sourceUrl: safeURL(location.href), canonicalUrl: alternatives[0] || safeURL(location.href), sourceType: 'original', status, wordCount, paywallDetectedOnOriginal: paywall, warnings, content, alternativeUrls: alternatives, ...(status === 'complete' ? {} : { errorCode: paywall ? 'ARTICLE_PAYWALLED' : 'ARTICLE_INCOMPLETE' }) };
  }
  if (tool === 'extract_component') {
    const node = select(args.selector);
    if (!node) fail('INVALID_ARGUMENT', 'No element matches the selector.');
    const clone = cleanClone(node), html = clone.outerHTML;
    const elements = [node, ...node.querySelectorAll('*')].slice(0, 200);
    const style = getComputedStyle(node);
    const tokens = Object.fromEntries([...style].filter(key => key.startsWith('--')).slice(0, 100).map(key => [key, style.getPropertyValue(key).slice(0, 1000)]));
    return { html: html.slice(0, 50000), truncated: html.length > 50000 || node.querySelectorAll('*').length >= 200, ...describe(node), designTokens: tokens, elements: elements.filter(el => !sensitive(el)).map(el => ({ ...(args.includeStyles === false ? { selector: selectorFor(el) } : describe(el, 200)), accessibility: { role: el.getAttribute('role')?.slice(0, 100) || null, label: el.getAttribute('aria-label')?.slice(0, 500) || null, expanded: el.getAttribute('aria-expanded')?.slice(0, 10) || null, disabled: el.getAttribute('aria-disabled')?.slice(0, 10) || null } })), images: [...clone.querySelectorAll('img')].slice(0, 40).map(el => ({ src: safeURL(el.src), alt: el.getAttribute('alt')?.slice(0, 1000) || null })), warnings: ['Observable current state only. Explicit interactions are required to inspect additional states.'] };
  }
  const sessions = globalThis.__billyObservations ||= new Map();
  if (tool === 'stop_observation' && args.all === true) {
    for (const session of sessions.values()) { session.active = false; clearTimeout(session.timer); cancelAnimationFrame(session.frame); session.observer?.disconnect(); for (const [type, listener] of session.listeners) document.removeEventListener(type, listener, true); }
    sessions.clear(); return { stopped: true };
  }
  const snapshot = session => ({ observationId: session.id, origin: session.origin, startedAt: session.startedAt, durationMs: Date.now() - session.startedAt, active: session.active, streams: session.streams, events: session.events.slice(), truncated: session.truncated, workflow: session.workflow ? { name: session.name, description: session.description, version: 1, parameters: { type: 'object', properties: session.parameters, required: Object.keys(session.parameters), additionalProperties: false }, steps: session.steps.slice() } : undefined });
  const stop = session => { session.active = false; clearTimeout(session.timer); cancelAnimationFrame(session.frame); session.observer?.disconnect(); for (const [type, listener] of session.listeners) document.removeEventListener(type, listener, true); };
  if (tool === 'get_browser_history') {
    const session = [...sessions.values()].find(item => item.history);
    if (!session) return { recording: false, events: [], truncated: false };
    const seconds = bounded(args.lastSeconds, 30, 1, 60);
    if (args.streams && (!Array.isArray(args.streams) || args.streams.some(s => !['console', 'network', 'interaction', 'dom', 'animation', 'navigation'].includes(s)))) fail('INVALID_ARGUMENT', 'Unsupported history stream.');
    while (session.events.length && session.events[0].timestamp < Date.now() - session.retentionMs) session.bytes -= JSON.stringify(session.events.shift()).length * 2;
    const events = session.events.filter(event => event.timestamp >= Date.now() - seconds * 1000 && (!args.streams || args.streams.includes(event.type)));
    const truncated = session.truncated;
    if (args.clear === true) { session.events = []; session.bytes = 0; session.truncated = false; }
    return { recording: session.active, events, truncated, startedAt: session.startedAt };
  }
  if (['get_observation', 'stop_observation', 'stop_workflow'].includes(tool)) {
    const session = sessions.get(args.observationId);
    if (!session || session.origin !== location.origin) fail('INVALID_ARGUMENT', 'Unknown observation in this page.');
    if (tool !== 'get_observation') stop(session);
    const result = snapshot(session);
    if (tool !== 'get_observation') sessions.delete(session.id);
    return result;
  }
  if (['start_observation', 'record_workflow', 'capture_animation'].includes(tool)) {
    for (const [id, session] of sessions) if (!session.active && Date.now() - session.startedAt > 60000) sessions.delete(id);
    if (sessions.size >= 10) fail('CAPTURE_LIMIT_EXCEEDED', 'At most ten observations per page. Stop an existing observation.');
    const durationMs = bounded(args.durationMs, tool === 'record_workflow' ? 60000 : 5000, 100, tool === 'record_workflow' ? 300000 : args.history === true ? 60000 : 5000), maxEvents = bounded(args.maxEvents, 1000, 1, 1000);
    const streams = args.streams ?? (tool === 'record_workflow' ? ['interaction', 'dom'] : tool === 'capture_animation' && args.capture ? [...new Set(args.capture.flatMap(kind => kind === 'domMutations' ? ['dom'] : ['computedStyles', 'animations'].includes(kind) ? ['animation'] : []))] : ['dom', 'animation']);
    if (!Array.isArray(streams) || streams.some(s => !['dom', 'animation', 'interaction', 'console', 'network', 'navigation'].includes(s))) fail('INVALID_ARGUMENT', 'Unsupported observation stream.');
    if (args.selector) select(args.selector);
    const session = { id: (crypto.randomUUID?.() || [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('')), origin: location.origin, startedAt: Date.now(), active: true, streams, events: [], truncated: false, listeners: [], steps: [], workflow: tool === 'record_workflow', history: args.history === true, retentionMs: bounded(args.retentionMs, 60000, 1000, 60000), bytes: 0, name: args.name || 'recorded_workflow', description: args.description || 'Recorded browser interactions', parameters: tool === 'record_workflow' ? { tabId: { type: 'integer', description: 'Billy-managed tab in the recorded origin.' } } : {} };
    sessions.set(session.id, session);
    const emit = event => {
      if (!session.active || location.href !== expectedURL) { stop(session); return; }
      const entry = { timestamp: Date.now(), ...event };
      const bytes = JSON.stringify(entry).length * 2;
      if (bytes > 50000) { session.truncated = true; return; }
      while (session.history && session.events.length && (session.events.length >= maxEvents || session.bytes + bytes > 500000 || session.events[0].timestamp < Date.now() - session.retentionMs)) { session.bytes -= JSON.stringify(session.events.shift()).length * 2; session.truncated = true; }
      if (session.events.length >= maxEvents || session.bytes + bytes > 500000) { session.truncated = true; return; }
      session.bytes += bytes; session.events.push(entry);
    };
    if (streams.includes('dom')) {
      session.observer = new MutationObserver(records => {
        for (const record of records.slice(0, 100)) if (!sensitive(record.target)) emit({ type: 'dom', mutation: record.type, selector: selectorFor(record.target), attribute: record.attributeName || undefined, added: record.addedNodes.length, removed: record.removedNodes.length });
      });
      session.observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'aria-expanded', 'aria-disabled'] });
    }
    if (streams.includes('interaction')) for (const type of ['click', 'keydown', 'input']) {
      const listener = event => {
        if (!event.isTrusted) return;
        const selector = selectorFor(event.target), secret = sensitive(event.target);
        const clickableInput = event.target.matches?.('input[type="checkbox"],input[type="radio"],input[type="button"],input[type="submit"],input[type="reset"]');
        const password = event.target.matches?.('input[type="password"]');
        const key = ['Enter', 'Escape', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key) ? event.key : undefined;
        emit({ type: 'interaction', action: type, selector, ...(key && !secret ? { key } : {}), ...(type === 'input' ? { valueOmitted: true } : {}) });
        if (session.workflow && session.steps.length >= Math.min(maxEvents, 100)) session.truncated = true;
        if (session.workflow && session.steps.length < Math.min(maxEvents, 100)) {
          if (type === 'click' && (!secret || clickableInput)) session.steps.push({ tool: 'click', expectedOrigin: location.origin, args: { tabId: '${tabId}', selector } });
          if (type === 'keydown' && key && !password) session.steps.push({ tool: 'key', expectedOrigin: location.origin, args: { tabId: '${tabId}', key } });
          if (type === 'input' && !clickableInput && !event.target.matches?.('input[type="file"]')) {
            const previous = session.steps.at(-1);
            if (previous?.tool === 'fill' && previous.args.selector === selector) return;
            const name = `input_${Object.keys(session.parameters).filter(key => key !== 'tabId').length + 1}`;
            session.parameters[name] = { type: 'string', description: 'Value omitted from recording; supply at replay.' };
            session.steps.push({ tool: 'fill', expectedOrigin: location.origin, args: { tabId: '${tabId}', selector, value: '${' + name + '}' } });
          }
        }
      };
      document.addEventListener(type, listener, true); session.listeners.push([type, listener]);
    }
    const sample = () => {
      if (!session.active) return;
      if (location.href !== expectedURL) { stop(session); return; }
      const node = args.selector ? select(args.selector) : document.body;
      if (node) {
        if (streams.includes('animation')) emit({ type: 'animation', ...describe(node), animations: (node.getAnimations?.({ subtree: true }) || []).slice(0, 20).map(animation => ({ name: animation.animationName || animation.transitionProperty || null, playState: animation.playState, currentTime: animation.currentTime, timing: animation.effect?.getComputedTiming(), keyframes: animation.effect?.getKeyframes().slice(0, 50), easingSource: 'observed', cssOnly: animation.constructor.name !== 'Animation' })) });
      }
      session.frame = requestAnimationFrame(sample);
    };
    if (streams.includes('animation')) sample();
    if (!session.history) session.timer = setTimeout(() => stop(session), Math.min(durationMs, expiresAt - Date.now()));
    if (tool !== 'capture_animation') return snapshot(session);
    const initialNode = args.selector ? select(args.selector) : document.body;
    const initialState = initialNode ? describe(initialNode) : null;
    try {
      if (args.trigger) {
        const trigger = { ...args.trigger, keys: args.trigger.keys ?? (args.trigger.key ? [args.trigger.key] : undefined) };
        const node = trigger.selector ? select(trigger.selector) : trigger.type === 'key' ? document.activeElement : select(args.selector);
        if (!node) fail('INVALID_ARGUMENT', 'Trigger target was not found.');
        if (!node.isConnected || !node.getClientRects().length || node.closest('[hidden],[inert]') || getComputedStyle(node).visibility === 'hidden' || node.disabled) fail('INVALID_ARGUMENT', 'Trigger target is hidden, inert or disabled.');
        check();
        if (trigger.type === 'click') node.click();
        else if (trigger.type === 'focus') node.focus();
        else if (trigger.type === 'hover') { node.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); node.dispatchEvent(new MouseEvent('mouseenter')); }
        else if (trigger.type === 'key') {
          if (!Array.isArray(trigger.keys) || !trigger.keys.length || trigger.keys.length > 5 || trigger.keys.some(k => typeof k !== 'string' || k.length > 20)) fail('INVALID_ARGUMENT', 'keys must contain one to five key names.');
          const options = { key: trigger.keys.at(-1), metaKey: trigger.keys.includes('Meta'), ctrlKey: trigger.keys.includes('Control'), altKey: trigger.keys.includes('Alt'), shiftKey: trigger.keys.includes('Shift'), bubbles: true, cancelable: true };
          node.dispatchEvent(new KeyboardEvent('keydown', options)); node.dispatchEvent(new KeyboardEvent('keyup', options));
        } else fail('INVALID_ARGUMENT', 'Unsupported trigger type.');
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(durationMs, Math.max(0, expiresAt - Date.now() - 1))));
      check(); stop(session);
      const result = snapshot(session); sessions.delete(session.id);
      const finalNode = args.selector ? select(args.selector) : document.body;
      const observed = new Map();
      for (const event of result.events) for (const animation of event.animations || []) {
        const key = JSON.stringify([animation.name, animation.keyframes]);
        if (observed.size < 20 && !observed.has(key)) observed.set(key, animation);
      }
      const animations = [...observed.values()];
      const allowed = new Set(['opacity', 'transform', 'width', 'height', 'top', 'left', 'right', 'bottom', 'color', 'backgroundColor', 'borderRadius']);
      const approximateCSS = animations.map((animation, index) => {
        const frames = (animation.keyframes || []).map(frame => {
          const offset = frame.computedOffset ?? frame.offset;
          if (!Number.isFinite(offset)) return '';
          const declarations = Object.entries(frame).filter(([key, value]) => allowed.has(key) && typeof value === 'string' && !/[{};]/.test(value)).map(([key, value]) => `${key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())}: ${value};`).join(' ');
          return declarations ? `  ${Math.round(offset * 10000) / 100}% { ${declarations} }` : '';
        }).filter(Boolean);
        return frames.length ? `@keyframes billy-observed-${index + 1} {\n${frames.join('\n')}\n}` : '';
      }).filter(Boolean).join('\n\n');
      return { ...result, animations, approximateCSS, cssApproximate: true, initialState, finalState: finalNode ? describe(finalNode) : null, warnings: ['Hover and key triggers are synthetic and may not activate native browser behavior or CSS :hover.', 'Sampled styles and exposed Web Animations metadata do not reconstruct canvas, video, or spring physics.'] };
    } finally { stop(session); sessions.delete(session.id); }
  }
  fail('UNKNOWN_TOOL', 'Unsupported instrumentation operation.');
}
