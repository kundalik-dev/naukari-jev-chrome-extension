import { identityOf } from '../shared/identity.ts';
import type { Settings } from '../shared/types.ts';
import { $, h, icon, themeButton, type IconName } from './dom.ts';

// ---------------------------------------------------------------------------
// The frame every full page shares: sidebar, top bar, and routing between the
// views of a page. A view is a <section data-view="id">; the URL hash picks it,
// so views can be linked to, reloaded and stepped through with Back.
// ---------------------------------------------------------------------------

export type Page = 'manage' | 'calibrate' | 'options';
interface NavItem { id: string; page: Page; label: string; icon: IconName }

const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: 'Workspace',
    items: [
      { id: 'overview', page: 'manage', label: 'Overview', icon: 'overview' },
      { id: 'jobs', page: 'manage', label: 'Jobs', icon: 'jobs' },
      { id: 'companies', page: 'manage', label: 'Companies', icon: 'companies' },
      { id: 'calibrate', page: 'calibrate', label: 'Calibrate', icon: 'calibrate' },
    ],
  },
  {
    group: 'Settings',
    items: [
      { id: 'profile', page: 'options', label: 'Profile', icon: 'profile' },
      { id: 'model', page: 'options', label: 'AI model', icon: 'model' },
      { id: 'scoring', page: 'options', label: 'Scoring', icon: 'scoring' },
      { id: 'data', page: 'options', label: 'Saved data', icon: 'data' },
      { id: 'backup', page: 'options', label: 'Backup', icon: 'backup' },
    ],
  },
];

const root = document.documentElement;
const narrow = matchMedia('(max-width: 860px)');

function userCard(s: Settings): HTMLElement {
  const who = identityOf(s);
  return h('a', { class: 'user', href: '../options/index.html#profile', title: who?.name ?? 'Set up your profile' },
    h('span', { class: 'avatar', 'aria-hidden': 'true' }, who?.initials ?? '+'),
    h('span', { class: 'user-text' },
      h('b', {}, who?.name ?? 'Set up your profile'),
      h('small', {}, who?.detail ?? 'Needed before scoring')));
}

export function mountShell(page: Page): void {
  const views = NAV.flatMap((g) => g.items).filter((i) => i.page === page);
  const links = new Map<string, HTMLAnchorElement>();

  const nav = h('nav', { 'aria-label': 'Main' });
  for (const g of NAV) {
    nav.append(h('p', { class: 'nav-group' }, g.group));
    for (const i of g.items) {
      const a = h('a', { class: 'nav-item', href: `../${i.page}/index.html#${i.id}`, title: i.label },
        icon(i.icon), h('span', {}, i.label));
      if (i.page === page) links.set(i.id, a);
      nav.append(a);
    }
  }

  const user = h('div', { class: 'sidebar-foot' });
  $('sidebar').append(
    h('a', { class: 'brand', href: '../manage/index.html#overview', title: 'Naukri Job Fit' },
      h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, h('i', {}), h('i', {}), h('i', {})),
      h('span', { class: 'brand-text' }, 'Naukri Job Fit')),
    nav, user);

  const drawUser = async (): Promise<void> => {
    const s = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }) as Settings;
    user.replaceChildren(userCard(s));
  };
  void drawUser();
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === 'local' && c['settings']) void drawUser();
  });

  // --- top bar ---
  const toggle = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Toggle sidebar', title: 'Toggle sidebar' });
  toggle.append(icon('panel'));
  const crumb = h('span', { class: 'crumb-group' });
  const title = h('h1', { class: 'crumb' });
  const theme = h('button', { class: 'icon-btn', type: 'button' });
  themeButton(theme);
  $('topbar').append(toggle, crumb, h('span', { class: 'crumb-sep', 'aria-hidden': 'true' }, '/'), title,
    h('span', { class: 'spacer' }), theme);

  // Wide screens shrink the sidebar to icons; narrow ones slide it over.
  const scrim = h('div', { class: 'scrim' });
  document.body.append(scrim);
  const setDrawer = (open: boolean): void => { root.classList.toggle('drawer', open); };
  toggle.addEventListener('click', () => {
    if (narrow.matches) { setDrawer(!root.classList.contains('drawer')); return; }
    const next = root.dataset['sidebar'] === 'rail' ? 'full' : 'rail';
    root.dataset['sidebar'] = next;
    localStorage.setItem('sidebar', next);
  });
  scrim.addEventListener('click', () => setDrawer(false));
  addEventListener('keydown', (e) => { if (e.key === 'Escape') setDrawer(false); });

  // --- views ---
  const route = (): void => {
    const view = views.find((v) => v.id === location.hash.slice(1)) ?? views[0]!;
    for (const el of document.querySelectorAll<HTMLElement>('[data-view]')) {
      el.hidden = el.dataset['view'] !== view.id;
    }
    for (const [id, a] of links) {
      if (id === view.id) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
    crumb.textContent = NAV.find((g) => g.items.includes(view))!.group;
    title.textContent = view.label;
    document.title = `${view.label} · Naukri Job Fit`;
    setDrawer(false);
    scrollTo(0, 0);
  };
  addEventListener('hashchange', route);
  route();
}
