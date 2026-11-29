import { db } from './db.js';

const ACTIVE_KEY = 'activeChildId';

export async function loadChildren() {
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

/** `?child=<id>` wins, then the remembered child, then the newest one. */
export function pickActiveChild(children) {
  if (!children.length) return null;
  const fromUrl = new URLSearchParams(window.location.search).get('child');
  const wanted = fromUrl || readActiveId();
  return children.find((c) => c.id === wanted) || children[children.length - 1];
}

export function childLabel(child) {
  if (child.name) return child.name;
  return child.status === 'pregnancy' ? 'Dedek (kandungan)' : 'Si kecil';
}

/** Session + children + active child, the setup every protected page needs. */
export async function loadChildContext() {
  const children = await loadChildren();
  const active = pickActiveChild(children);
  if (active) setActiveChild(active.id);
  return { children, active };
}
