import express from 'express';
import fs from 'fs';
import path from 'path';
import ffmpeg from 'fluent-ffmpeg';
import { fileURLToPath } from 'url';
import { getLibrary, scanMedia, findMediaById } from '../utils/scanner.js';
import { analyzeProbe } from '../utils/playability.js';
import { describeSubtitle, getExternalSubtitleVtt, getSubtitleVtt, listExternalSubtitles, resolveExternalSubtitleFile, toPublicSubtitle } from '../utils/subtitles.js';
import roomsRouter from './rooms.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const THUMB_DIR = path.join(__dirname, '..', 'public', 'thumbnails');

// Ensure thumbnails directory exists
if (!fs.existsSync(THUMB_DIR)) {
  fs.mkdirSync(THUMB_DIR, { recursive: true });
}

const router = express.Router();

router.use('/rooms', roomsRouter);

router.get('/library', (req, res) => {
  res.json(getLibrary());
});

router.post('/scan', async (req, res) => {
  await scanMedia();
  res.json({ success: true, library: getLibrary() });
});

router.get('/thumbnail', (req, res) => {
  const { id } = req.query;
  if (!id) return res.status(400).send('Missing id');

  const library = getLibrary();
  const movies = [
    ...(library.movies || []),
    ...(library.marvel || []).filter(item => item.type !== 'tv')
  ];
  const shows = [
    ...(library.shows || []),
    ...(library.marvel || []).filter(item => item.type === 'tv')
  ];
  let media = movies.find(m => m.id === id);
  if (!media) {
    for (const show of shows) {
      if (show.id === id) {
        // Use first episode of show for thumbnail
        media = show.episodes[0];
        break;
      }
      const ep = show.episodes.find(e => e.id === id);
      if (ep) {
        media = ep;
        break;
      }
    }
  }

  if (!media) return res.status(404).send('Media not found');

  const thumbPath = path.join(THUMB_DIR, `${id}.jpg`);

  if (fs.existsSync(thumbPath)) {
    return res.sendFile(thumbPath);
  }

  // Generate thumbnail on the fly
  ffmpeg(media.path)
    .on('end', () => {
      res.sendFile(thumbPath);
    })
    .on('error', (err) => {
      console.error('Error generating thumbnail:', err.message);
      res.status(500).send('Thumbnail generation failed');
    })
    .screenshots({
      count: 1,
      timestamps: ['10%'],
      folder: THUMB_DIR,
      filename: `${id}.jpg`
    });
});


router.get('/metadata', (req, res) => {
  const { id } = req.query;
  if (!id) return res.status(400).send('Missing id');

  const media = findMediaById(id);
  if (!media) return res.status(404).send('Media not found');

  ffmpeg.ffprobe(media.path, (err, metadata) => {
    if (err) {
      console.error('ffprobe error:', err.message);
      return res.status(500).json({ error: 'Failed to probe media' });
    }
    const play = analyzeProbe(metadata, path.extname(media.path).toLowerCase());
    const embedded = metadata.streams
      .filter(s => s.codec_type === 'subtitle')
      .map(describeSubtitle);
    const external = listExternalSubtitles(media.path).map(toPublicSubtitle);
    res.json({
      ...play,
      subtitles: [...external, ...embedded]
    });
  });
});



router.get('/subtitle', async (req, res) => {
  const { id, index } = req.query;
  if (!id || index === undefined) return res.status(400).send('Missing id or index');

  const media = findMediaById(id);
  if (!media) return res.status(404).send('Media not found');

  try {
    const vttPath = String(index).startsWith('f')
      ? await getExternalSubtitleVtt(id, index, media.path)
      : await getSubtitleVtt(id, index, media.path);
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(path.resolve(vttPath));
  } catch (err) {
    console.error('Subtitle extract failed:', err.message);
    if (err.status === 404) return res.status(404).send('Subtitle file not found');
    res.status(415).send('Subtitle track cannot be converted to text');
  }
});

// Raw sidecar file for direct-play clients (mpv/libmpv). No FFmpeg conversion.
router.get('/subtitle-file', (req, res) => {
  const { id, index } = req.query;
  if (!id || index === undefined) return res.status(400).send('Missing id or index');

  const media = findMediaById(id);
  if (!media) return res.status(404).send('Media not found');

  try {
    const file = resolveExternalSubtitleFile(index, media.path);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(file.fileName)}"`);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.sendFile(path.resolve(file.path));
  } catch (err) {
    console.error('Raw subtitle serve failed:', err.message);
    if (err.status === 400) return res.status(400).send(err.message);
    if (err.status === 404) return res.status(404).send('Subtitle file not found');
    return res.status(500).send('Failed to serve subtitle file');
  }
});

export default router;
