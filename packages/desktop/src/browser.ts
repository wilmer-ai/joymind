import { BrowserWindow, session } from 'electron';
import type { PageInput, PagePreview } from '@joymind/core';

// The only page loaded is our empty shell. Build a fresh text-only document
// from inert template nodes. Never copy URLs, styles, handlers or form controls.
function inspect(html: string, options: PageInput) {
  const input = document.createElement('template');
  input.innerHTML = html;
  const title = input.content.querySelector('title')?.textContent?.slice(0, 160) ?? '';
  const allowed =
    /^(P|PRE|ARTICLE|HEADER|FOOTER|H[1-6]|SECTION|MAIN|ASIDE|NAV|UL|OL|LI|DIV|SPAN|STRONG|EM|CODE|BR|BLOCKQUOTE|DETAILS|SUMMARY|TABLE|TR|TD|TH|A)$/;
  let count = 0;
  function copy(node: Node, parent: HTMLElement, depth: number) {
    if (++count > 20000 || depth > 64) throw Error('Complex page');
    if (node.nodeType === 3) {
      parent.append(document.createTextNode(node.textContent ?? ''));
      return;
    }
    if (
      !(node instanceof HTMLElement) ||
      node.hidden ||
      /^(TITLE|HEAD|BASE|META|LINK|SCRIPT|STYLE|IFRAME|OBJECT|NOSCRIPT|EMBED|TEMPLATE|INPUT|TEXTAREA|SELECT)$/.test(node.tagName)
    )
      return;
    const el = document.createElement(allowed.test(node.tagName) ? node.tagName : 'span');
    if (node.id) el.id = node.id;
    if (node.className) el.className = node.className;
    if (node.tagName === 'DETAILS' && node.hasAttribute('open')) el.setAttribute('open', '');
    parent.appendChild(el);
    for (const child of node.childNodes) copy(child, el, depth + 1);
  }
  for (const node of input.content.childNodes) copy(node, document.body, 0);
  let expanded = 0;
  if (options.expand)
    for (const details of document.querySelectorAll('details:not([open])')) {
      if (expanded >= 24) break;
      details.querySelector<HTMLElement>(':scope > summary')?.click();
      if (details.hasAttribute('open')) expanded++;
    }
  const nodes = options.selector ? [...document.body.querySelectorAll<HTMLElement>(options.selector)] : [document.body];
  const selected = new Set(nodes);
  const visible = nodes.filter((n) => {
    if (!n.getClientRects().length) return false;
    for (let parent = n.parentElement; parent; parent = parent.parentElement) if (selected.has(parent)) return false;
    return true;
  });
  const raw = visible
    .map((n) => n.innerText)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const text = raw.slice(0, 12000);
  return {
    title,
    text,
    matches: visible.length,
    expanded,
    truncated: raw.length > text.length,
    passed: !!text && text.includes(options.expected),
  };
}

export async function inspectPage(html: string, input: PageInput, protect: (s: string) => string): Promise<PagePreview> {
  const isolated = session.fromPartition('joymind-inspector', { cache: false });
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_web, _permission, callback) => callback(false));
  isolated.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !details.url.startsWith('data:text/html,') }));
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      session: isolated,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: false,
    },
  });
  const timer = setTimeout(() => {
    if (!win.isDestroyed()) win.destroy();
  }, 6000);
  try {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    await win.loadURL(
      'data:text/html,' +
        encodeURIComponent(
          "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; base-uri 'none'; form-action 'none'\"><body>",
        ),
    );
    const data = (await win.webContents.executeJavaScriptInIsolatedWorld(1001, [
      { code: '(' + inspect.toString() + ')(' + JSON.stringify(html) + ',' + JSON.stringify(input) + ')' },
    ])) as ReturnType<typeof inspect>;
    return { ...data, url: input.url || 'local HTML', title: protect(data.title), text: protect(data.text) };
  } finally {
    clearTimeout(timer);
    if (!win.isDestroyed()) win.destroy();
  }
}
