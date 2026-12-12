import express from 'express';
import { findMediaById } from '../utils/scanner.js';
import {
  createRoom,
  getRoomSnapshot,
  heartbeat,
  joinRoom,
  leaveRoom,
  syncToLaggard,
  updateRoomState
} from '../utils/roomsStore.js';

const router = express.Router();

const noStore = (res) => {
  res.setHeader('Cache-Control', 'no-store');
};

const sendError = (res, err) => {
  const status = err.status || 500;
  if (status >= 500) console.error('Room error:', err.message);
  res.status(status).json({ error: err.message || 'Room error' });
};

router.post('/', (req, res) => {
  try {
    const { mediaId, title, deviceId, name } = req.body || {};
    if (!findMediaById(mediaId)) {
      return res.status(404).json({ error: 'Media not found' });
    }
    const room = createRoom({ mediaId, title, deviceId, name });
    noStore(res);
    res.status(201).json(room);
  } catch (err) {
    sendError(res, err);
  }
});

router.get('/:code', (req, res) => {
  try {
    const room = getRoomSnapshot(req.params.code);
    noStore(res);
    res.json(room);
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/:code/join', (req, res) => {
  try {
    const { deviceId, name } = req.body || {};
    const room = joinRoom(req.params.code, { deviceId, name });
    noStore(res);
    res.json(room);
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/:code/state', (req, res) => {
  try {
    const { deviceId, playing, positionMs, mediaId, title } = req.body || {};
    const room = updateRoomState(req.params.code, {
      deviceId,
      playing,
      positionMs,
      mediaId,
      title
    });
    noStore(res);
    res.json(room);
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/:code/heartbeat', (req, res) => {
  try {
    const { deviceId, positionMs } = req.body || {};
    const room = heartbeat(req.params.code, { deviceId, positionMs });
    noStore(res);
    res.json(room);
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/:code/sync', (req, res) => {
  try {
    const { deviceId } = req.body || {};
    const room = syncToLaggard(req.params.code, { deviceId });
    noStore(res);
    res.json(room);
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/:code/leave', (req, res) => {
  try {
    const { deviceId } = req.body || {};
    const result = leaveRoom(req.params.code, { deviceId });
    noStore(res);
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
});

export default router;
