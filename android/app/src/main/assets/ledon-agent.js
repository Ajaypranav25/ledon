/*
 * Ledon page script. PROTOCOL.md section 3 is its contract.
 *
 * The app evaluates this file inside a wrapper function on every call, then calls
 * LEDON.<method>(args) and returns JSON.stringify({ ok, value | error }). Nothing here
 * may rely on running more than once per page; the only state kept between calls is
 * the ref registry on the non-enumerable window property __ledon_v1.
 *
 * Coordinates in and out are "visual CSS px": (clientX - visualViewport.offsetLeft)
 * * visualViewport.scale, i.e. CSS px as they appear on screen. Multiply by
 * devicePixelRatio to get WebView pixels.
 */
var LEDON = (function () {
  'use strict';

  var VERSION = 1;
  var MAX_ELEMENTS = 60000;
  var MAX_CHARS = 2000000;
  var NAME_MAX = 80;
  var VALUE_MAX = 80;
  var URL_MAX = 100;
  var SVG_NS = 'http://www.w3.org/2000/svg';

  var SKIP_TAGS = {
    SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, HEAD: 1, META: 1, LINK: 1, TITLE: 1,
    OPTION: 1, OPTGROUP: 1, DATALIST: 1, PARAM: 1, SOURCE: 1, TRACK: 1, AREA: 1, MAP: 1
  };
  var ROLE_ALIASES = {
    button: 'button', link: 'link', checkbox: 'checkbox', radio: 'radio', 'switch': 'switch',
    tab: 'tab', menuitem: 'menuitem', menuitemcheckbox: 'menuitem', menuitemradio: 'menuitem',
    option: 'option', combobox: 'combobox', listbox: 'listbox', textbox: 'textbox',
    searchbox: 'searchbox', slider: 'slider', spinbutton: 'textbox', treeitem: 'treeitem'
  };
  var NAME_FROM_CONTENT = {
    button: 1, link: 1, clickable: 1, tab: 1, menuitem: 1, option: 1, treeitem: 1,
    checkbox: 1, radio: 1, 'switch': 1
  };
  var TEXT_INPUTS = {
    text: 1, email: 1, password: 1, search: 1, tel: 1, url: 1, number: 1,
    date: 1, 'datetime-local': 1, month: 1, week: 1, time: 1
  };
  var BUTTON_INPUTS = { button: 1, submit: 1, reset: 1, image: 1, file: 1, color: 1 };
  var INTERACTIVE_SELECTOR = [
    'a[href]', 'button', 'input:not([type="hidden"])', 'select', 'textarea', 'summary',
    '[contenteditable=""]', '[contenteditable="true"]', '[contenteditable="plaintext-only"]',
    '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="radio"]', '[role="switch"]',
    '[role="tab"]', '[role="menuitem"]', '[role="option"]', '[onclick]',
    '[tabindex]:not([tabindex="-1"])'
  ].join(',');
  var FOCUSABLE_SELECTOR = [
    'a[href]', 'button:not([disabled])', 'input:not([type="hidden"]):not([disabled])',
    'select:not([disabled])', 'textarea:not([disabled])', 'summary',
    '[contenteditable=""]', '[contenteditable="true"]', '[tabindex]:not([tabindex="-1"])'
  ].join(',');
  // key name -> [KeyboardEvent.key, KeyboardEvent.code, keyCode]
  var KEYS = {
    Enter: ['Enter', 'Enter', 13], Tab: ['Tab', 'Tab', 9], Escape: ['Escape', 'Escape', 27],
    Backspace: ['Backspace', 'Backspace', 8], Delete: ['Delete', 'Delete', 46],
    ArrowUp: ['ArrowUp', 'ArrowUp', 38], ArrowDown: ['ArrowDown', 'ArrowDown', 40],
    ArrowLeft: ['ArrowLeft', 'ArrowLeft', 37], ArrowRight: ['ArrowRight', 'ArrowRight', 39],
    PageUp: ['PageUp', 'PageUp', 33], PageDown: ['PageDown', 'PageDown', 34],
    Home: ['Home', 'Home', 36], End: ['End', 'End', 35], Space: [' ', 'Space', 32]
  };

  // ---------------------------------------------------------------- registry

  function registry() {
    var r = window.__ledon_v1;
    if (!r || r.v !== VERSION) {
      r = { v: VERSION, seq: 0, byEl: new WeakMap(), byRef: new Map() };
      try {
        Object.defineProperty(window, '__ledon_v1', {
          value: r, configurable: true, enumerable: false, writable: true
        });
      } catch (e) {
        window.__ledon_v1 = r;
      }
    }
    return r;
  }

  function refFor(el) {
    var r = registry();
    var ref = r.byEl.get(el);
    if (!ref) {
      ref = 'e' + (++r.seq);
      r.byEl.set(el, ref);
      r.byRef.set(ref, typeof WeakRef === 'function' ? new WeakRef(el) : { deref: function () { return el; } });
    }
    return ref;
  }

  function elFor(ref) {
    var holder = registry().byRef.get(String(ref == null ? '' : ref).trim());
    var el = holder ? holder.deref() : null;
    return el && el.isConnected ? el : null;
  }

  function requireEl(ref) {
    var el = elFor(ref);
    if (!el) throw new Error('stale_ref: no element ' + ref + ' on this page');
    return el;
  }

  // ---------------------------------------------------------------- small helpers

  function collapse(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function trunc(s, n) { s = String(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  function quote(s) { return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'; }
  function repeat(s, n) { var out = ''; for (var i = 0; i < n; i++) out += s; return out; }
  function isElement(n) { return !!n && n.nodeType === 1; }
  function tagOf(el) { return el && el.tagName ? String(el.tagName).toUpperCase() : ''; }
  function inputType(el) { return String(el.getAttribute('type') || 'text').toLowerCase(); }
  function winOf(el) { return (el && el.ownerDocument && el.ownerDocument.defaultView) || window; }
  function styleOf(el) { return winOf(el).getComputedStyle(el); }
  function find(list, pred) { for (var i = 0; i < list.length; i++) if (pred(list[i])) return list[i]; return null; }

  function composedParent(el) {
    if (el.assignedSlot) return el.assignedSlot;
    if (el.parentElement) return el.parentElement;
    var root = el.getRootNode ? el.getRootNode() : null;
    return root && root.host ? root.host : null;
  }

  function containsDeep(ancestor, node) {
    var guard = 0;
    while (node && guard++ < 200) {
      if (node === ancestor) return true;
      node = isElement(node) ? composedParent(node) : node.parentNode;
    }
    return false;
  }

  function textOf(el) {
    var t;
    try { t = el.innerText; } catch (e) { t = null; }
    if (t == null) t = el.textContent || '';
    return collapse(t);
  }

  function childNodesOf(node) {
    if (node.shadowRoot) return node.shadowRoot.childNodes;
    if (tagOf(node) === 'SLOT' && typeof node.assignedNodes === 'function') {
      var assigned = node.assignedNodes({ flatten: true });
      if (assigned.length) return assigned;
    }
    return node.childNodes;
  }

  // ---------------------------------------------------------------- roles, names, states

  function roleOf(el) {
    var aria = collapse(el.getAttribute('role')).toLowerCase().split(' ')[0];
    if (aria && ROLE_ALIASES[aria]) return ROLE_ALIASES[aria];
    switch (tagOf(el)) {
      case 'A': return el.hasAttribute('href') ? 'link' : null;
      case 'BUTTON': return 'button';
      case 'SUMMARY': return 'button';
      case 'TEXTAREA': return 'textbox';
      case 'SELECT': return el.multiple ? 'listbox' : 'combobox';
      case 'INPUT': {
        var t = inputType(el);
        if (t === 'hidden') return null;
        if (t === 'checkbox') return 'checkbox';
        if (t === 'radio') return 'radio';
        if (t === 'range') return 'slider';
        if (t === 'search') return 'searchbox';
        if (BUTTON_INPUTS[t]) return 'button';
        return 'textbox';
      }
    }
    if (el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable)) return 'textbox';
    return null;
  }

  function isHeuristicClickable(el, st) {
    var tag = tagOf(el);
    if (tag === 'BODY' || tag === 'HTML' || tag === 'LABEL' || tag === 'IFRAME') return false;
    if (el.hasAttribute('onclick')) return true;
    if (el.hasAttribute('tabindex') && el.tabIndex >= 0) return true;
    if (st.cursor !== 'pointer') return false;
    var p = composedParent(el);
    if (p && isElement(p) && styleOf(p).cursor === 'pointer') return false; // inherited, not its own
    var r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (r.width * r.height > 0.6 * window.innerWidth * window.innerHeight) return false; // backdrops
    return true;
  }

  function labelText(label, control) {
    var parts = [];
    (function rec(n) {
      for (var c = n.firstChild; c; c = c.nextSibling) {
        if (c === control) continue;
        if (c.nodeType === 3) parts.push(c.data);
        else if (c.nodeType === 1) {
          var tg = tagOf(c);
          if (tg === 'SELECT' || tg === 'TEXTAREA' || tg === 'INPUT' || tg === 'SCRIPT' || tg === 'STYLE') continue;
          rec(c);
        }
      }
    })(label);
    return collapse(parts.join(' '));
  }

  function accName(el, role, tag, type) {
    var n = collapse(el.getAttribute('aria-label'));
    if (!n) {
      var ids = collapse(el.getAttribute('aria-labelledby'));
      if (ids) {
        n = collapse(ids.split(' ').map(function (id) {
          var x = el.ownerDocument.getElementById(id);
          return x ? textOf(x) : '';
        }).join(' '));
      }
    }
    if (!n && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') && el.labels && el.labels.length) {
      n = collapse(Array.prototype.map.call(el.labels, function (l) { return labelText(l, el); }).join(' '));
    }
    if (!n && tag === 'INPUT' && (type === 'submit' || type === 'button' || type === 'reset')) {
      n = collapse(el.value) || (type === 'submit' ? 'Submit' : type === 'reset' ? 'Reset' : '');
    }
    if (!n && (tag === 'IMG' || (tag === 'INPUT' && type === 'image'))) n = collapse(el.getAttribute('alt'));
    if (!n && NAME_FROM_CONTENT[role]) {
      n = textOf(el);
      if (!n) { var img = el.querySelector('img[alt]'); if (img) n = collapse(img.getAttribute('alt')); }
      if (!n) { var lab = el.querySelector('[aria-label]'); if (lab) n = collapse(lab.getAttribute('aria-label')); }
      if (!n) { var tt = el.querySelector('title'); if (tt) n = collapse(tt.textContent); }
    }
    if (!n) n = collapse(el.getAttribute('placeholder') || el.getAttribute('data-placeholder'));
    if (!n) n = collapse(el.getAttribute('title'));
    if (!n && tag === 'INPUT' && type === 'file') n = 'Choose file';
    return trunc(n, NAME_MAX);
  }

  function statesOf(el, role, tag, type) {
    var s = [];
    var isField = tag === 'INPUT' || tag === 'TEXTAREA';
    var rich = role === 'textbox' && !isField && el.isContentEditable;
    if ((role === 'textbox' || role === 'searchbox') && tag === 'INPUT' && type !== 'text' && type !== 'search') s.push('type=' + type);
    if (role === 'button' && tag === 'INPUT' && (type === 'file' || type === 'color')) s.push('type=' + type);
    if (tag === 'TEXTAREA') s.push('multiline');
    if (rich) s.push('rich');
    var ac = el.getAttribute('aria-checked');
    if ((tag === 'INPUT' && (type === 'checkbox' || type === 'radio') && el.checked) || ac === 'true') s.push('checked');
    if (ac === 'mixed' || (tag === 'INPUT' && el.indeterminate)) s.push('mixed');
    if (el.getAttribute('aria-selected') === 'true') s.push('selected');
    if (el.getAttribute('aria-pressed') === 'true') s.push('pressed');
    var cur = el.getAttribute('aria-current');
    if (cur && cur !== 'false') s.push('current');
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') s.push('disabled');
    if (isField && el.readOnly) s.push('readonly');
    if (el.required || el.getAttribute('aria-required') === 'true') s.push('required');
    var ex = el.getAttribute('aria-expanded');
    if (ex === 'true') s.push('expanded');
    else if (ex === 'false') s.push('collapsed');
    else if (tag === 'SUMMARY' && el.parentElement && tagOf(el.parentElement) === 'DETAILS') {
      s.push(el.parentElement.open ? 'expanded' : 'collapsed');
    }
    if (role === 'textbox' || role === 'searchbox') {
      if (isField) {
        if (type === 'password') s.push(el.value ? 'value=•••' : 'value=""');
        else s.push('value=' + quote(trunc(collapse(el.value), VALUE_MAX)));
      } else if (rich) {
        s.push('value=' + quote(trunc(textOf(el), VALUE_MAX)));
      }
    }
    if (tag === 'SELECT') {
      if (el.multiple) {
        var chosen = Array.prototype.filter.call(el.options, function (o) { return o.selected; })
          .map(function (o) { return collapse(o.text); });
        s.push('selected=' + quote(trunc(chosen.join(', '), VALUE_MAX)));
      } else {
        var o = el.options[el.selectedIndex];
        s.push('value=' + quote(trunc(o ? collapse(o.text) : '', VALUE_MAX)));
      }
      s.push(el.options.length + ' options');
    }
    if (role === 'slider' && tag === 'INPUT') {
      s.push('value=' + quote(el.value));
      if (el.min !== '') s.push('min=' + el.min);
      if (el.max !== '') s.push('max=' + el.max);
    }
    return s;
  }

  function linkTarget(el) {
    var href = el.getAttribute('href');
    if (!href || /^\s*javascript:/i.test(href)) return '';
    if (href.charAt(0) === '#') return trunc(href, URL_MAX);
    var u;
    try { u = new URL(href, el.ownerDocument.baseURI); } catch (e) { return ''; }
    return trunc(u.origin === location.origin ? u.pathname + u.search + u.hash : u.href, URL_MAX);
  }

  // Returns {role, name, href, states} for interactive elements, null otherwise.
  function interactiveInfo(el, st) {
    var role = roleOf(el);
    if (!role) {
      if (!isHeuristicClickable(el, st)) return null;
      if (el.querySelector(INTERACTIVE_SELECTOR)) return null; // a container of real controls
      role = 'clickable';
    }
    var tag = tagOf(el);
    var type = tag === 'INPUT' ? inputType(el) : '';
    return {
      role: role,
      name: accName(el, role, tag, type),
      href: role === 'link' && tag === 'A' ? linkTarget(el) : '',
      states: statesOf(el, role, tag, type)
    };
  }

  function formatItem(ref, info) {
    var s = '[' + ref + ' ' + info.role;
    if (info.name) s += ' ' + quote(info.name);
    if (info.href) s += ' → ' + info.href;
    if (info.states.length) s += ' (' + info.states.join(', ') + ')';
    return s + ']';
  }

  function describe(el) {
    if (!isElement(el)) return 'nothing';
    var info = null;
    try { info = interactiveInfo(el, styleOf(el)); } catch (e) { info = null; }
    if (info) return info.role + (info.name ? ' ' + quote(info.name) : '');
    var t = trunc(textOf(el), 40);
    return tagOf(el).toLowerCase() + (t ? ' ' + quote(t) : '');
  }

  function nearestInteractive(el) {
    var cur = el, guard = 0;
    while (isElement(cur) && guard++ < 15) {
      var tag = tagOf(cur);
      if (tag === 'BODY' || tag === 'HTML') break;
      try { if (interactiveInfo(cur, styleOf(cur))) return cur; } catch (e) { /* detached */ }
      cur = composedParent(cur);
    }
    return el;
  }

  function isEditable(el) {
    if (!isElement(el)) return false;
    var tag = tagOf(el);
    if (tag === 'TEXTAREA') return !el.disabled && !el.readOnly;
    if (tag === 'INPUT') return !!TEXT_INPUTS[inputType(el)] && !el.disabled && !el.readOnly;
    return !!el.isContentEditable;
  }

  // ---------------------------------------------------------------- snapshot

  function snapshot(args) {
    var full = !(args && args.mode === 'interactive');
    var lines = [];
    var buf = '';
    var prefix = '';
    var inHeading = 0;
    var refs = 0;
    var count = 0;
    var chars = 0;
    var truncated = false;

    function flush() {
      var t = collapse(buf);
      buf = '';
      if (!t || truncated) return;
      var line = prefix + t;
      chars += line.length + 1;
      if (chars > MAX_CHARS) { truncated = true; return; }
      lines.push(line);
      // later lines of the same list item are continuation lines
      if (prefix.slice(-2) === '- ') prefix = prefix.slice(0, -2) + '  ';
    }

    function emitRef(el, info, block) {
      refs++;
      var item = formatItem(refFor(el), info);
      if ((!full && !inHeading) || (block && !inHeading)) { flush(); buf = item; flush(); }
      else buf += ' ' + item + ' ';
    }

    function walkFrame(el, depth) {
      var doc = null;
      try { doc = el.contentDocument; } catch (e) { doc = null; }
      if (doc && doc.body) { flush(); walk(doc.body, depth, true); flush(); return; }
      if (!full) return;
      var src = el.getAttribute('src') || '';
      var origin = src;
      try { origin = new URL(src, location.href).origin; } catch (e) { /* keep raw */ }
      if (!src || origin === 'null') origin = src ? trunc(src, 40) : 'about:blank';
      flush();
      buf = '[iframe: cross-origin ' + trunc(origin, URL_MAX) + ' (not readable)]';
      flush();
    }

    function walkChildren(node, depth, textVisible) {
      var kids = childNodesOf(node);
      for (var i = 0; i < kids.length && !truncated; i++) walk(kids[i], depth, textVisible);
    }

    function walk(node, depth, textVisible) {
      if (truncated) return;
      if (node.nodeType === 3) {
        if ((full || inHeading) && textVisible) buf += node.data;
        return;
      }
      if (node.nodeType === 11) { walkChildren(node, depth, textVisible); return; }
      if (node.nodeType !== 1) return;
      var el = node;
      if (++count > MAX_ELEMENTS) { truncated = true; return; }
      var tag = tagOf(el);
      if (SKIP_TAGS[tag]) return;
      if (el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('inert')) return;
      var st = styleOf(el);
      var display = st.display;
      if (display === 'none') return;
      if (display !== 'contents' && typeof el.checkVisibility === 'function' && !el.checkVisibility()) return;
      var visible = st.visibility === 'visible';
      var block = !(display.indexOf('inline') === 0 || display === 'contents');

      var info = visible ? interactiveInfo(el, st) : null;
      if (info) { emitRef(el, info, block); return; }

      if (tag === 'IFRAME' || tag === 'FRAME') { walkFrame(el, depth); return; }
      if (tag === 'IMG') {
        if (full && visible) {
          var alt = collapse(el.getAttribute('alt'));
          if (alt) buf += ' [image: ' + trunc(alt, NAME_MAX) + '] ';
        }
        return;
      }
      if (el.namespaceURI === SVG_NS) return;
      if (tag === 'BR') { if (full || inHeading) flush(); return; }

      var h = /^H([1-6])$/.exec(tag);
      if (h) {
        flush();
        var savedH = prefix;
        prefix = repeat('#', +h[1]) + ' ';
        inHeading++;
        walkChildren(el, depth, visible);
        flush();
        inHeading--;
        prefix = savedH;
        return;
      }
      if (tag === 'LI' || display === 'list-item') {
        flush();
        var savedLi = prefix;
        prefix = savedLi.replace(/- $/, '  ') + '- ';
        walkChildren(el, depth + 1, visible);
        flush();
        prefix = savedLi;
        return;
      }
      if (display === 'table-cell') {
        if (collapse(buf)) buf += ' | ';
        walkChildren(el, depth, visible);
        return;
      }
      if (block) { flush(); walkChildren(el, depth, visible); flush(); return; }
      walkChildren(el, depth, visible);
    }

    var root = document.body || document.documentElement;
    if (root) walk(root, 0, true);
    flush();
    if (truncated) lines.push('[snapshot truncated: the page is very large]');
    return { text: lines.join('\n'), refCount: refs, url: location.href, title: document.title };
  }

  // ---------------------------------------------------------------- geometry

  function viewport() {
    var v = window.visualViewport;
    return v ? { w: v.width, h: v.height, s: v.scale || 1, ox: v.offsetLeft, oy: v.offsetTop }
      : { w: window.innerWidth, h: window.innerHeight, s: 1, ox: 0, oy: 0 };
  }
  function toVisual(cx, cy) { var v = viewport(); return { x: (cx - v.ox) * v.s, y: (cy - v.oy) * v.s }; }
  function fromVisual(x, y) { var v = viewport(); return { x: x / v.s + v.ox, y: y / v.s + v.oy }; }

  function frameOffset(el) {
    var dx = 0, dy = 0, w = winOf(el), guard = 0;
    while (w && w !== window && guard++ < 10) {
      var fe = null;
      try { fe = w.frameElement; } catch (e) { fe = null; }
      if (!fe) break;
      var r = fe.getBoundingClientRect();
      dx += r.left + fe.clientLeft;
      dy += r.top + fe.clientTop;
      w = winOf(fe);
    }
    return { x: dx, y: dy };
  }

  function clientRect(el) {
    var r = el.getBoundingClientRect(), o = frameOffset(el);
    return { left: r.left + o.x, top: r.top + o.y, width: r.width, height: r.height };
  }

  function visiblePart(r) {
    var v = viewport();
    var left = Math.max(r.left, v.ox), top = Math.max(r.top, v.oy);
    var right = Math.min(r.left + r.width, v.ox + v.w), bottom = Math.min(r.top + r.height, v.oy + v.h);
    if (right <= left || bottom <= top) return null;
    return { left: left, top: top, width: right - left, height: bottom - top };
  }

  function needsScroll(r) {
    var v = viewport(), p = visiblePart(r);
    if (!p) return true;
    return p.width < Math.min(r.width, v.w) * 0.6 || p.height < Math.min(r.height, v.h) * 0.6;
  }

  function scrollIntoViewSafe(el) {
    try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); }
    catch (e) { el.scrollIntoView(); }
  }

  function centreOf(el, scroll) {
    var r = clientRect(el);
    if (scroll && needsScroll(r)) { scrollIntoViewSafe(el); r = clientRect(el); }
    var p = visiblePart(r) || r;
    return { r: r, part: visiblePart(r), x: p.left + p.width / 2, y: p.top + p.height / 2 };
  }

  function deepElementFromPoint(cx, cy) {
    var x = cx, y = cy, el = document.elementFromPoint(x, y), guard = 0;
    while (el && guard++ < 20) {
      if (el.shadowRoot) {
        var inner = el.shadowRoot.elementFromPoint(x, y);
        if (inner && inner !== el) { el = inner; continue; }
      }
      var tag = tagOf(el);
      if (tag === 'IFRAME' || tag === 'FRAME') {
        var d = null;
        try { d = el.contentDocument; } catch (e) { d = null; }
        if (d) {
          var r = el.getBoundingClientRect();
          x = x - r.left - el.clientLeft;
          y = y - r.top - el.clientTop;
          var inner2 = d.elementFromPoint(x, y);
          if (inner2) { el = inner2; continue; }
        }
      }
      break;
    }
    return el;
  }

  function isLabelFor(hit, el) {
    var cur = hit, guard = 0;
    while (isElement(cur) && guard++ < 6) {
      if (tagOf(cur) === 'LABEL' && cur.control === el) return true;
      cur = composedParent(cur);
    }
    return false;
  }

  // ---------------------------------------------------------------- focus and text input

  function deepActive() {
    var a = document.activeElement, guard = 0;
    while (a && guard++ < 20) {
      if (a.shadowRoot && a.shadowRoot.activeElement) { a = a.shadowRoot.activeElement; continue; }
      var tag = tagOf(a);
      if (tag === 'IFRAME' || tag === 'FRAME') {
        var d = null;
        try { d = a.contentDocument; } catch (e) { d = null; }
        if (d && d.activeElement && d.activeElement !== d.body) { a = d.activeElement; continue; }
      }
      break;
    }
    return a;
  }

  function caretToEnd(el) {
    var tag = tagOf(el);
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      try { var n = el.value.length; el.setSelectionRange(n, n); } catch (e) { /* email/number */ }
      return;
    }
    if (el.isContentEditable) {
      var doc = el.ownerDocument, range = doc.createRange(), sel = winOf(el).getSelection();
      range.selectNodeContents(el);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }

  function selectAllIn(el) {
    var tag = tagOf(el);
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      try { el.select(); } catch (e) { /* ignore */ }
      return;
    }
    var range = el.ownerDocument.createRange(), sel = winOf(el).getSelection();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function fire(el, type, init) {
    var w = winOf(el);
    var Ctor = type === 'input' && typeof w.InputEvent === 'function' ? w.InputEvent : w.Event;
    var opts = { bubbles: true, composed: true };
    for (var k in init) if (Object.prototype.hasOwnProperty.call(init, k)) opts[k] = init[k];
    el.dispatchEvent(new Ctor(type, opts));
  }

  // Sets .value through the prototype setter so frameworks that patch the instance
  // property (React's value tracker) notice the change, then fires input + change.
  function setNativeValue(el, value) {
    var proto = Object.getPrototypeOf(el), desc = null, guard = 0;
    while (proto && !desc && guard++ < 10) {
      desc = Object.getOwnPropertyDescriptor(proto, 'value');
      proto = Object.getPrototypeOf(proto);
    }
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
    fire(el, 'input', {});
    fire(el, 'change', {});
  }

  function focusEl(el) {
    try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) { /* ignore */ } }
  }

  // ---------------------------------------------------------------- methods

  function pageInfo() {
    var se = document.scrollingElement || document.documentElement;
    var v = viewport();
    var act = deepActive();
    var hasFocus = act && act !== document.body && act !== document.documentElement;
    return {
      url: location.href,
      title: document.title,
      readyState: document.readyState,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      scrollWidth: se ? se.scrollWidth : 0,
      scrollHeight: se ? se.scrollHeight : 0,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      vvWidth: v.w,
      vvHeight: v.h,
      vvScale: v.s,
      vvOffsetLeft: v.ox,
      vvOffsetTop: v.oy,
      dpr: window.devicePixelRatio || 1,
      focused: hasFocus ? describe(act) : null
    };
  }

  function locate(a) {
    var el = elFor(a.ref);
    if (!el) return { found: false };
    var c = centreOf(el, !!a.scroll);
    var hit = deepElementFromPoint(c.x, c.y);
    var obscured = null;
    if (hit && hit !== el && !containsDeep(el, hit) && !isLabelFor(hit, el)) obscured = describe(nearestInteractive(hit));
    var centre = toVisual(c.x, c.y), tl = toVisual(c.r.left, c.r.top), s = viewport().s;
    return {
      found: true,
      x: centre.x,
      y: centre.y,
      rect: { left: tl.x, top: tl.y, width: c.r.width * s, height: c.r.height * s },
      inViewport: !!c.part,
      description: describe(el),
      editable: isEditable(el),
      obscuredBy: obscured
    };
  }

  function describeAt(a) {
    var p = fromVisual(+a.x, +a.y);
    var hit = deepElementFromPoint(p.x, p.y);
    if (!hit) return { description: 'nothing', ref: null, editable: false };
    var target = nearestInteractive(hit);
    return { description: describe(target), ref: refFor(target), editable: isEditable(target) };
  }

  function fireClick(el, cx, cy) {
    var w = winOf(el), o = frameOffset(el);
    var base = {
      bubbles: true, cancelable: true, composed: true, view: w,
      clientX: cx - o.x, clientY: cy - o.y, button: 0
    };
    function withExtra(extra) {
      var out = {};
      for (var k in base) out[k] = base[k];
      for (var j in extra) out[j] = extra[j];
      return out;
    }
    if (typeof w.PointerEvent === 'function') {
      el.dispatchEvent(new w.PointerEvent('pointerdown', withExtra({ pointerId: 1, pointerType: 'touch', isPrimary: true, buttons: 1 })));
    }
    el.dispatchEvent(new w.MouseEvent('mousedown', withExtra({ buttons: 1 })));
    focusEl(el);
    if (typeof w.PointerEvent === 'function') {
      el.dispatchEvent(new w.PointerEvent('pointerup', withExtra({ pointerId: 1, pointerType: 'touch', isPrimary: true, buttons: 0 })));
    }
    el.dispatchEvent(new w.MouseEvent('mouseup', withExtra({ buttons: 0 })));
    if (typeof el.click === 'function') el.click();
    else el.dispatchEvent(new w.MouseEvent('click', withExtra({ buttons: 0 })));
  }

  function click(a) {
    var el, x, y;
    if (a.ref != null) {
      el = requireEl(a.ref);
      var c = centreOf(el, true);
      x = c.x; y = c.y;
    } else {
      var p = fromVisual(+a.x, +a.y);
      x = p.x; y = p.y;
      el = deepElementFromPoint(x, y);
      if (!el) throw new Error('bad_args: nothing at ' + a.x + ',' + a.y);
    }
    var described = describe(nearestInteractive(el));
    fireClick(el, x, y);
    return { description: described };
  }

  function focusRef(a) {
    var el = requireEl(a.ref);
    if (needsScroll(clientRect(el))) scrollIntoViewSafe(el);
    var target = el;
    if (!isEditable(el) && el.querySelector) {
      var inner = el.querySelector('input:not([type="hidden"]),textarea,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]');
      if (inner && isEditable(inner)) target = inner;
    }
    focusEl(target);
    if (isEditable(target)) caretToEnd(target);
    var active = deepActive();
    var focused = active === target || (active && containsDeep(target, active));
    return { description: describe(target), editable: isEditable(target) && !!focused };
  }

  function typeText(a) {
    var text = String(a.text == null ? '' : a.text);
    var el = deepActive();
    if (!isEditable(el)) {
      var what = el && el !== document.body && el !== document.documentElement ? describe(el) : 'nothing is focused';
      throw new Error('not_editable: ' + what);
    }
    var doc = el.ownerDocument;
    var isField = tagOf(el) === 'INPUT' || tagOf(el) === 'TEXTAREA';
    var read = function () { return isField ? el.value : el.textContent; };
    if (a.clear && read() !== '') {
      selectAllIn(el);
      var deleted = false;
      try { deleted = doc.execCommand('delete', false); } catch (e) { deleted = false; }
      if (read() !== '') {
        if (isField) setNativeValue(el, '');
        else if (!deleted) { el.textContent = ''; fire(el, 'input', { inputType: 'deleteContentBackward' }); }
      }
    }
    if (text) {
      var before = read();
      var inserted = false;
      try { inserted = doc.execCommand('insertText', false, text); } catch (e) { inserted = false; }
      if (!inserted || read() === before) {
        if (isField) setNativeValue(el, before + text);
        else throw new Error('insert_failed: this editor ignored script input for ' + describe(el));
      }
    }
    return { description: describe(el), length: text.length };
  }

  function selectOption(a) {
    var el = requireEl(a.ref);
    if (tagOf(el) !== 'SELECT') {
      throw new Error('bad_args: not a native select: ' + describe(el) + '. Click it, then click the option.');
    }
    var opts = Array.prototype.slice.call(el.options);
    var m = null;
    if (a.value != null) {
      m = find(opts, function (o) { return o.value === String(a.value); });
    } else if (a.label != null) {
      var want = collapse(a.label), lw = want.toLowerCase();
      m = find(opts, function (o) { return collapse(o.text) === want; }) ||
        find(opts, function (o) { return collapse(o.text).toLowerCase() === lw; }) ||
        find(opts, function (o) { return lw !== '' && collapse(o.text).toLowerCase().indexOf(lw) >= 0; });
    }
    if (!m) {
      var listed = opts.slice(0, 25).map(function (o) { return quote(collapse(o.text)); }).join(', ');
      var what = a.value != null ? 'value ' + quote(a.value) : 'label ' + quote(a.label);
      throw new Error('bad_args: no option matching ' + what + '; options: ' + listed + (opts.length > 25 ? ', …' : ''));
    }
    if (m.disabled) throw new Error('bad_args: option ' + quote(collapse(m.text)) + ' is disabled');
    focusEl(el);
    if (el.multiple) {
      m.selected = true;
      fire(el, 'input', {});
      fire(el, 'change', {});
    } else {
      setNativeValue(el, m.value);
    }
    return { description: describe(el), label: collapse(m.text), value: m.value };
  }

  function scrollableAncestor(el, dx, dy) {
    var cur = el, guard = 0;
    while (cur && guard++ < 60) {
      if (isElement(cur)) {
        var tag = tagOf(cur);
        if (tag === 'BODY' || tag === 'HTML') return null;
        var st = styleOf(cur);
        var oy = st.overflowY, ox = st.overflowX;
        var canY = dy !== 0 && (oy === 'auto' || oy === 'scroll' || oy === 'overlay') && cur.scrollHeight > cur.clientHeight + 1;
        var canX = dx !== 0 && (ox === 'auto' || ox === 'scroll' || ox === 'overlay') && cur.scrollWidth > cur.clientWidth + 1;
        if (canY || canX) return cur;
        cur = composedParent(cur);
      } else {
        cur = cur.parentNode;
      }
    }
    return null;
  }

  function scrollState(el, isPage) {
    var se = document.scrollingElement || document.documentElement;
    var box = isPage ? se : el;
    return {
      x: isPage ? window.scrollX : el.scrollLeft,
      y: isPage ? window.scrollY : el.scrollTop,
      sw: box.scrollWidth,
      sh: box.scrollHeight,
      cw: isPage ? window.innerWidth : el.clientWidth,
      ch: isPage ? window.innerHeight : el.clientHeight
    };
  }

  function scrollTarget(el, dx, dy) {
    var isPage = !el;
    var before = scrollState(el, isPage);
    if (isPage) window.scrollBy({ left: dx, top: dy, behavior: 'instant' });
    else el.scrollBy({ left: dx, top: dy, behavior: 'instant' });
    var after = scrollState(el, isPage);
    return { el: el, isPage: isPage, after: after, moved: after.x !== before.x || after.y !== before.y };
  }

  function scroll(a) {
    var dx = +a.dx || 0, dy = +a.dy || 0;
    var res;
    if (a.x != null && a.y != null) {
      var p = fromVisual(+a.x, +a.y);
      res = scrollTarget(scrollableAncestor(deepElementFromPoint(p.x, p.y), dx, dy), dx, dy);
    } else {
      res = scrollTarget(null, dx, dy);
      if (!res.moved) {
        // App-like pages scroll an inner element; try the one under the viewport centre.
        var v = viewport();
        var inner = scrollableAncestor(deepElementFromPoint(v.ox + v.w / 2, v.oy + v.h / 2), dx, dy);
        if (inner) res = scrollTarget(inner, dx, dy);
      }
    }
    return {
      target: res.isPage ? 'page' : describe(res.el),
      moved: res.moved,
      scrollX: res.after.x,
      scrollY: res.after.y,
      scrollWidth: res.after.sw,
      scrollHeight: res.after.sh,
      clientWidth: res.after.cw,
      clientHeight: res.after.ch
    };
  }

  function isShown(el) {
    if (typeof el.checkVisibility === 'function') return el.checkVisibility({ visibilityProperty: true });
    return el.getClientRects().length > 0 && styleOf(el).visibility === 'visible';
  }

  function check(a) {
    var text = a.text != null && String(a.text) !== '' ? collapse(a.text).toLowerCase() : null;
    var matched;
    if (a.selector) {
      var list;
      try { list = document.querySelectorAll(a.selector); } catch (e) { throw new Error('bad_args: invalid CSS selector ' + quote(a.selector)); }
      matched = false;
      for (var i = 0; i < list.length && !matched; i++) {
        if (!isShown(list[i])) continue;
        if (text == null || textOf(list[i]).toLowerCase().indexOf(text) >= 0) matched = true;
      }
    } else if (text != null) {
      matched = !!document.body && textOf(document.body).toLowerCase().indexOf(text) >= 0;
    } else {
      matched = true;
    }
    return { matched: a.gone ? !matched : matched };
  }

  function focusNext(el, backwards) {
    var all = Array.prototype.filter.call(document.querySelectorAll(FOCUSABLE_SELECTOR), isShown);
    if (!all.length) return;
    var i = all.indexOf(el);
    var next = all[(i + (backwards ? -1 : 1) + all.length) % all.length];
    focusEl(next);
  }

  function hasRole(el, roles) {
    var r = collapse(el.getAttribute('role')).toLowerCase();
    return roles.indexOf(r) >= 0;
  }

  function keyDefault(k, el) {
    var tag = tagOf(el), doc = el.ownerDocument, type = tag === 'INPUT' ? inputType(el) : '';
    if (k === 'Enter') {
      if (tag === 'TEXTAREA' || (el.isContentEditable && tag !== 'INPUT')) { doc.execCommand('insertText', false, '\n'); return; }
      if (tag === 'INPUT' && el.form && !BUTTON_INPUTS[type] && type !== 'checkbox' && type !== 'radio') {
        if (typeof el.form.requestSubmit === 'function') el.form.requestSubmit(); else el.form.submit();
        return;
      }
      if (tag === 'A' || tag === 'BUTTON' || tag === 'SUMMARY' || BUTTON_INPUTS[type] || hasRole(el, ['button', 'link', 'menuitem', 'tab'])) el.click();
      return;
    }
    if (k === 'Space') {
      if (tag === 'BUTTON' || tag === 'SUMMARY' || type === 'checkbox' || type === 'radio' || BUTTON_INPUTS[type] ||
        hasRole(el, ['button', 'checkbox', 'switch', 'radio', 'tab', 'menuitem'])) { el.click(); return; }
      if (isEditable(el)) { doc.execCommand('insertText', false, ' '); return; }
      window.scrollBy(0, window.innerHeight * 0.8);
      return;
    }
    if (k === 'Backspace') { if (isEditable(el)) doc.execCommand('delete'); return; }
    if (k === 'Delete') { if (isEditable(el)) doc.execCommand('forwardDelete'); return; }
    if (k === 'Tab') { focusNext(el, false); return; }
    if (k === 'Escape') { if (typeof el.blur === 'function' && el !== document.body) el.blur(); return; }
    if (isEditable(el)) return;
    var h = window.innerHeight;
    if (k === 'Home') { window.scrollTo(window.scrollX, 0); return; }
    if (k === 'End') { window.scrollTo(window.scrollX, (document.scrollingElement || document.documentElement).scrollHeight); return; }
    var d = { PageDown: [0, h * 0.9], PageUp: [0, -h * 0.9], ArrowDown: [0, 40], ArrowUp: [0, -40], ArrowLeft: [-40, 0], ArrowRight: [40, 0] }[k];
    if (d) window.scrollBy(d[0], d[1]);
  }

  function key(a) {
    var spec = KEYS[a.key];
    if (!spec) throw new Error('bad_args: unknown key ' + quote(a.key));
    var el = deepActive() || document.body;
    var w = winOf(el);
    var send = function (type) {
      return el.dispatchEvent(new w.KeyboardEvent(type, {
        key: spec[0], code: spec[1], keyCode: spec[2], which: spec[2],
        bubbles: true, cancelable: true, composed: true
      }));
    };
    var proceed = send('keydown');
    if (spec[0] === 'Enter' || spec[0] === ' ') proceed = send('keypress') && proceed;
    if (proceed) keyDefault(a.key, el);
    send('keyup');
    return { description: el === document.body ? 'page' : describe(el) };
  }

  return {
    version: VERSION,
    snapshot: snapshot,
    pageInfo: pageInfo,
    locate: locate,
    describeAt: describeAt,
    click: click,
    focus: focusRef,
    type: typeText,
    selectOption: selectOption,
    scroll: scroll,
    check: check,
    key: key
  };
})();
