// Urdu for every screen (2026-12-07). Most screens are written in English
// directly in the components; rather than rewrite every page around t() keys,
// this layer swaps known English UI phrases for Urdu in the rendered page while
// Urdu is selected, and puts the English back when the user switches again.
//
// - Only exact, whole phrases from ur-ui.json are replaced, so business names,
//   chat messages, addresses and other user content are never touched.
// - Anything inside [translate="no"] or [data-no-translate] is skipped, as are
//   inputs' typed values, code, and the icon font.
// - The dictionary loads on demand, so English users never download it.
// - A phrase missing from the dictionary simply stays in English.
// Copy of client/src/i18n/domTranslate.js; keep the two in step.

const ATTRIBUTES = ['placeholder', 'title', 'aria-label', 'alt'];
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE', 'PRE', 'TEXTAREA', 'svg', 'SVG']);
const SKIP_CLASSES = ['material-symbols-outlined', 'icon'];

let dictionary = null;
let observer = null;
let active = false;
let englishTitle = '';
const originalText = new WeakMap(); // Text node -> English text
const originalAttributes = new WeakMap(); // Element -> { attribute: English }
const touchedText = new Set();
const touchedElements = new Set();

const normalise = (text) => text.replace(/\s+/g, ' ').trim();

function lookup(text) {
  if (!dictionary || !text) return null;
  const key = normalise(text);
  if (!key || !/[A-Za-z]/.test(key)) return null;
  return dictionary[key] || null;
}

function skipped(element) {
  for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
    if (SKIP_TAGS.has(node.tagName)) return true;
    if (node.getAttribute('translate') === 'no' || node.hasAttribute('data-no-translate')) return true;
    if (node.isContentEditable) return true;
    if (node.classList && SKIP_CLASSES.some((name) => node.classList.contains(name))) return true;
  }
  return false;
}

function translateTextNode(node) {
  const current = node.nodeValue;
  const urdu = lookup(current);
  if (!urdu) return;
  if (node.parentElement && skipped(node.parentElement)) return;
  const lead = current.match(/^\s*/)[0];
  const trail = current.match(/\s*$/)[0];
  originalText.set(node, current);
  touchedText.add(node);
  node.nodeValue = `${lead}${urdu}${trail}`;
}

function translateAttributes(element) {
  if (skipped(element)) return;
  for (const name of ATTRIBUTES) {
    const value = element.getAttribute(name);
    const urdu = lookup(value);
    if (!urdu) continue;
    const saved = originalAttributes.get(element) || {};
    saved[name] = value;
    originalAttributes.set(element, saved);
    touchedElements.add(element);
    element.setAttribute(name, urdu);
  }
  // Buttons rendered as <input type="submit" value="Save">.
  if (element.tagName === 'INPUT' && ['submit', 'button'].includes(element.type)) {
    const urdu = lookup(element.value);
    if (urdu) {
      const saved = originalAttributes.get(element) || {};
      saved.value = element.value;
      originalAttributes.set(element, saved);
      touchedElements.add(element);
      element.value = urdu;
    }
  }
}

function translateTree(root) {
  if (!root) return;
  if (root.nodeType === 3) { translateTextNode(root); return; }
  if (root.nodeType !== 1 || skipped(root)) return;
  translateAttributes(root);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      if (node.nodeType === 1) return skipped(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === 3) translateTextNode(node);
    else translateAttributes(node);
  }
}

function translateTitle() {
  const urdu = lookup(document.title);
  if (urdu) { englishTitle = document.title; document.title = urdu; }
}

function onMutations(records) {
  if (!active) return;
  for (const record of records) {
    if (record.type === 'characterData') translateTextNode(record.target);
    else if (record.type === 'attributes') translateAttributes(record.target);
    else record.addedNodes.forEach(translateTree);
  }
  if (lookup(document.title)) translateTitle();
}

async function loadDictionary(loader) {
  if (dictionary) return dictionary;
  const module = await loader();
  dictionary = module.default || module;
  return dictionary;
}

/** Turns the Urdu layer on or off. `loader` returns the dictionary module (a dynamic import). */
export async function setPageLanguage(code, loader) {
  if (code === 'ur') {
    await loadDictionary(loader);
    active = true;
    translateTree(document.body);
    translateTitle();
    if (!observer) {
      observer = new MutationObserver(onMutations);
      observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES });
      new MutationObserver(() => { if (active) translateTitle(); }).observe(document.querySelector('title') || document.head, { childList: true, subtree: true, characterData: true });
    }
    return;
  }
  active = false;
  // Put the English back exactly as it was.
  for (const node of touchedText) {
    const english = originalText.get(node);
    if (english != null && node.isConnected) node.nodeValue = english;
  }
  touchedText.clear();
  for (const element of touchedElements) {
    const saved = originalAttributes.get(element) || {};
    for (const [name, value] of Object.entries(saved)) {
      if (name === 'value') element.value = value; else element.setAttribute(name, value);
    }
  }
  touchedElements.clear();
  if (englishTitle) { document.title = englishTitle; englishTitle = ''; }
}

/** For tests: translate a phrase the same way the page does. */
export function translatePhrase(text, words) {
  const key = normalise(String(text || ''));
  return (words || dictionary || {})[key] || null;
}
