import { ensureDisplayName, getDeviceId } from './deviceIdentity';

const API_BASE = import.meta.env.VITE_API_BASE || '/api';

const jsonFetch = async (path, options = {}) => {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    },
    cache: 'no-store'
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Room request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
};

export const roomIdentity = () => ({
  deviceId: getDeviceId(),
  name: ensureDisplayName()
});

export const createWatchRoom = ({ mediaId, title }) => {
  const { deviceId, name } = roomIdentity();
  return jsonFetch('/rooms', {
    method: 'POST',
    body: JSON.stringify({ mediaId, title, deviceId, name })
  });
};

export const joinWatchRoom = (code) => {
  const { deviceId, name } = roomIdentity();
  return jsonFetch(`/rooms/${encodeURIComponent(code)}/join`, {
    method: 'POST',
    body: JSON.stringify({ deviceId, name })
  });
};

export const fetchWatchRoom = (code) =>
  jsonFetch(`/rooms/${encodeURIComponent(code)}`);

export const postWatchRoomState = (code, { playing, positionMs }) => {
  const { deviceId } = roomIdentity();
  return jsonFetch(`/rooms/${encodeURIComponent(code)}/state`, {
    method: 'POST',
    body: JSON.stringify({ deviceId, playing, positionMs })
  });
};

export const heartbeatWatchRoom = (code, { positionMs } = {}) => {
  const { deviceId } = roomIdentity();
  return jsonFetch(`/rooms/${encodeURIComponent(code)}/heartbeat`, {
    method: 'POST',
    body: JSON.stringify({
      deviceId,
      ...(Number.isFinite(positionMs) ? { positionMs } : {})
    })
  });
};

/** Align everyone to the furthest-behind viewer (host or guest). */
export const syncWatchRoom = (code) => {
  const { deviceId } = roomIdentity();
  return jsonFetch(`/rooms/${encodeURIComponent(code)}/sync`, {
    method: 'POST',
    body: JSON.stringify({ deviceId })
  });
};

export const leaveWatchRoom = (code) => {
  const { deviceId } = roomIdentity();
  return jsonFetch(`/rooms/${encodeURIComponent(code)}/leave`, {
    method: 'POST',
    body: JSON.stringify({ deviceId })
  }).catch(() => ({ closed: true }));
};

/** Best-effort leave on tab close (avoids React Strict Mode wiping the host room). */
export const leaveWatchRoomKeepalive = (code) => {
  if (!code) return;
  const { deviceId } = roomIdentity();
  try {
    fetch(`${API_BASE}/rooms/${encodeURIComponent(code)}/leave`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId }),
      keepalive: true,
      cache: 'no-store'
    }).catch(() => {});
  } catch {
    // ignore
  }
};
