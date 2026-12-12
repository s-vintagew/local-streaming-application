const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 4;
const MEMBER_TTL_MS = 20_000;
const ROOM_IDLE_TTL_MS = 15 * 60_000;
const CLEAN_EVERY_MS = 5_000;

/** @type {Map<string, object>} */
const rooms = new Map();

const now = () => Date.now();

const makeCode = () => {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return code;
};

const uniqueCode = () => {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const code = makeCode();
    if (!rooms.has(code)) return code;
  }
  throw new Error('Could not allocate room code');
};

const normalizeCode = (code) => String(code || '').trim().toUpperCase();

const cleanName = (name) => {
  const trimmed = String(name || '').trim().slice(0, 32);
  return trimmed || 'Guest';
};

const publicMember = (member) => ({
  deviceId: member.deviceId,
  name: member.name,
  isHost: member.isHost,
  lastSeen: member.lastSeen,
  positionMs: Number.isFinite(member.positionMs) ? member.positionMs : null
});

const snapshot = (room) => {
  const members = [...room.members.values()]
    .sort((a, b) => Number(b.isHost) - Number(a.isHost) || a.name.localeCompare(b.name))
    .map(publicMember);

  return {
    code: room.code,
    mediaId: room.mediaId,
    title: room.title,
    hostDeviceId: room.hostDeviceId,
    playing: room.playing,
    positionMs: room.positionMs,
    updatedAt: room.updatedAt,
    syncAt: room.syncAt || 0,
    syncedDeviceId: room.syncedDeviceId || null,
    createdAt: room.createdAt,
    members,
    memberCount: members.length,
    serverNow: now()
  };
};

const setMemberPosition = (member, positionMs) => {
  if (!member || !Number.isFinite(positionMs)) return;
  member.positionMs = Math.max(0, Math.floor(positionMs));
};

const touchRoom = (room) => {
  room.lastActivity = now();
};

export const createRoom = ({ mediaId, title, deviceId, name }) => {
  if (!mediaId || !deviceId) {
    const err = new Error('mediaId and deviceId are required');
    err.status = 400;
    throw err;
  }

  const code = uniqueCode();
  const ts = now();
  const host = {
    deviceId: String(deviceId),
    name: cleanName(name),
    isHost: true,
    lastSeen: ts,
    positionMs: 0
  };

  const room = {
    code,
    mediaId: String(mediaId),
    title: String(title || '').trim().slice(0, 200) || String(mediaId),
    hostDeviceId: host.deviceId,
    members: new Map([[host.deviceId, host]]),
    playing: false,
    positionMs: 0,
    updatedAt: ts,
    syncAt: 0,
    syncedDeviceId: null,
    createdAt: ts,
    lastActivity: ts
  };

  rooms.set(code, room);
  return snapshot(room);
};

export const getRoom = (code) => {
  const room = rooms.get(normalizeCode(code));
  if (!room) {
    const err = new Error('Room not found');
    err.status = 404;
    throw err;
  }
  return room;
};

export const joinRoom = (code, { deviceId, name }) => {
  if (!deviceId) {
    const err = new Error('deviceId is required');
    err.status = 400;
    throw err;
  }

  const room = getRoom(code);
  const id = String(deviceId);
  const existing = room.members.get(id);
  const ts = now();

  if (existing) {
    existing.name = cleanName(name || existing.name);
    existing.lastSeen = ts;
  } else {
    room.members.set(id, {
      deviceId: id,
      name: cleanName(name),
      isHost: id === room.hostDeviceId,
      lastSeen: ts,
      positionMs: room.positionMs || 0
    });
  }

  touchRoom(room);
  return snapshot(room);
};

export const updateRoomState = (code, { deviceId, playing, positionMs, mediaId, title }) => {
  if (!deviceId) {
    const err = new Error('deviceId is required');
    err.status = 400;
    throw err;
  }

  const room = getRoom(code);
  if (String(deviceId) !== room.hostDeviceId) {
    const err = new Error('Only the host can update playback state');
    err.status = 403;
    throw err;
  }

  const host = room.members.get(room.hostDeviceId);
  if (host) {
    host.lastSeen = now();
    if (Number.isFinite(positionMs)) setMemberPosition(host, positionMs);
  }

  if (typeof playing === 'boolean') room.playing = playing;
  if (Number.isFinite(positionMs)) {
    room.positionMs = Math.max(0, Math.floor(positionMs));
  }
  if (mediaId) room.mediaId = String(mediaId);
  if (title) room.title = String(title).trim().slice(0, 200);

  room.updatedAt = now();
  touchRoom(room);
  return snapshot(room);
};

export const heartbeat = (code, { deviceId, positionMs }) => {
  if (!deviceId) {
    const err = new Error('deviceId is required');
    err.status = 400;
    throw err;
  }

  const room = getRoom(code);
  const member = room.members.get(String(deviceId));
  if (!member) {
    const err = new Error('Not a member of this room');
    err.status = 403;
    throw err;
  }

  member.lastSeen = now();
  setMemberPosition(member, positionMs);
  touchRoom(room);
  return snapshot(room);
};

/** Any member: jump the shared playhead to the furthest-behind reported position. */
export const syncToLaggard = (code, { deviceId }) => {
  if (!deviceId) {
    const err = new Error('deviceId is required');
    err.status = 400;
    throw err;
  }

  const room = getRoom(code);
  const caller = room.members.get(String(deviceId));
  if (!caller) {
    const err = new Error('Not a member of this room');
    err.status = 403;
    throw err;
  }

  caller.lastSeen = now();

  let lagging = null;
  for (const member of room.members.values()) {
    if (!Number.isFinite(member.positionMs)) continue;
    if (!lagging || member.positionMs < lagging.positionMs) {
      lagging = member;
    }
  }

  if (!lagging) {
    lagging = {
      deviceId: room.hostDeviceId,
      positionMs: room.positionMs || 0
    };
  }

  const ts = now();
  room.positionMs = Math.max(0, Math.floor(lagging.positionMs));
  room.updatedAt = ts;
  room.syncAt = ts;
  room.syncedDeviceId = lagging.deviceId;
  touchRoom(room);
  return snapshot(room);
};

export const leaveRoom = (code, { deviceId }) => {
  if (!deviceId) {
    const err = new Error('deviceId is required');
    err.status = 400;
    throw err;
  }

  const normalized = normalizeCode(code);
  const room = rooms.get(normalized);
  if (!room) {
    return { closed: true, code: normalized };
  }

  const id = String(deviceId);
  room.members.delete(id);
  touchRoom(room);

  if (id === room.hostDeviceId || room.members.size === 0) {
    rooms.delete(normalized);
    return { closed: true, code: normalized, reason: id === room.hostDeviceId ? 'host_left' : 'empty' };
  }

  return { closed: false, room: snapshot(room) };
};

export const getRoomSnapshot = (code) => snapshot(getRoom(code));

const prune = () => {
  const ts = now();
  for (const [code, room] of rooms) {
    for (const [id, member] of room.members) {
      if (ts - member.lastSeen > MEMBER_TTL_MS) {
        room.members.delete(id);
      }
    }

    const hostGone = !room.members.has(room.hostDeviceId);
    const idle = ts - room.lastActivity > ROOM_IDLE_TTL_MS;
    if (hostGone || idle || room.members.size === 0) {
      rooms.delete(code);
    }
  }
};

setInterval(prune, CLEAN_EVERY_MS).unref?.();
