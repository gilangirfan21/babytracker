import { db } from './db.js';

const ACTIVE_KEY = 'activeChildId';

// Pending invites for this account's email turn into memberships here, so a
// shared child shows up on the invitee's first page load after login.
// Ignored if sharing.sql hasn't been run yet.
let invitesChecked = false;
async function acceptInvites() {
  if (invitesChecked) return;
  invitesChecked = true;
  try {
    await db.rpc('accept_child_invites');
  } catch {
    /* optional feature */
  }
}

export async function loadChildren() {
  await acceptInvites();
  const { data, error } = await db.from('children').select('*').order('created_at', { ascending: true });
  if (error) throw error;
  return data || [];
}

function readActiveId() {
  try {
    return localStorage.getItem(ACTIVE_KEY);
  } catch {
    return null;
  }
}

export function setActiveChild(id) {
  try {
    localStorage.setItem(ACTIVE_KEY, id);
  } catch {
    /* per-device convenience only */
  }
}

/**
 * `?child=<id>` wins, then the child remembered on this device. With neither
 * (a new phone or browser), prefer the newest child that's already born, since
 * that's where the daily tracking (Minum, Pertumbuhan) lives, else the newest.
 */
export function pickActiveChild(children) {
  if (!children.length) return null;
  const fromUrl = new URLSearchParams(window.location.search).get('child');
  const wanted = fromUrl || readActiveId();
  const remembered = children.find((c) => c.id === wanted);
  if (remembered) return remembered;
  const born = children.filter((c) => c.status === 'born');
  return born[born.length - 1] || children[children.length - 1];
}

export function childLabel(child) {
  if (child.name) return child.name;
  return child.status === 'pregnancy' ? 'Dedek (kandungan)' : 'Si kecil';
}

/** How many USG rows a child has (its pregnancy history). 0 on error. */
export async function countUsg(childId) {
  const { count, error } = await db
    .from('measurements')
    .select('id', { count: 'exact', head: true })
    .eq('child_id', childId);
  if (error) return 0;
  return count || 0;
}

/**
 * "Pertumbuhan | Kehamilan" switch for a born child that still has USG history,
 * so the pregnancy pages stay reachable after the menu turns into growth mode.
 * Renders into #phase-tabs; renders nothing when there is no USG history.
 */
export function renderPhaseTabs(current, usgCount, { growthHref, pregnancyHref }) {
  const mount = document.getElementById('phase-tabs');
  if (!mount || !usgCount) return;
  const tab = (key, href, label) => {
    const on = key === current;
    const cls = on
      ? 'bg-orange-500 text-neutral-950'
      : 'text-neutral-600 hover:text-orange-500 dark:text-neutral-400';
    return `<a href="${href}" ${on ? 'aria-current="page"' : ''} class="rounded-full px-4 py-1.5 transition ${cls}">${label}</a>`;
  };
  mount.innerHTML = `
    <div class="mb-8 inline-flex gap-1 rounded-full border border-neutral-200 p-1 text-sm font-medium dark:border-neutral-800">
      ${tab('growth', growthHref, 'Pertumbuhan')}
      ${tab('pregnancy', pregnancyHref, `Kehamilan · ${usgCount} USG`)}
    </div>`;
}

/** Session + children + active child, the setup every protected page needs. */
export async function loadChildContext() {
  const children = await loadChildren();
  const active = pickActiveChild(children);
  if (active) setActiveChild(active.id);
  return { children, active };
}
