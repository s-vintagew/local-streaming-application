const DEVICE_ID_KEY = 'vs_device_id';
const DISPLAY_NAME_KEY = 'vs_display_name';

const fallbackUuid = () =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });

/** Anonymous browser identity — persists in localStorage for this origin/profile. */
export function getDeviceId() {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && existing.length >= 8) return existing;
    const id =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : fallbackUuid();
    localStorage.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    return fallbackUuid();
  }
}

export function getDisplayName() {
  try {
    const value = localStorage.getItem(DISPLAY_NAME_KEY);
    if (value && value.trim()) return value.trim().slice(0, 32);
  } catch {
    // ignore
  }
  return '';
}

export function setDisplayName(name) {
  const cleaned = String(name || '').trim().slice(0, 32);
  try {
    if (!cleaned) localStorage.removeItem(DISPLAY_NAME_KEY);
    else localStorage.setItem(DISPLAY_NAME_KEY, cleaned);
  } catch {
    // ignore
  }
  return cleaned;
}

export function ensureDisplayName() {
  const existing = getDisplayName();
  if (existing) return existing;
  const generated = `Viewer ${getDeviceId().slice(0, 4).toUpperCase()}`;
  return setDisplayName(generated) || generated;
}
