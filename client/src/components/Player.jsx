import { useState, useRef, useEffect } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import Hls from 'hls.js';
import { Play, Pause, SkipBack, SkipForward, ArrowLeft, Settings, Volume2, VolumeX, Maximize, Minimize, MessageSquare, Users, Copy, Check, LogOut, RefreshCw } from 'lucide-react';
import ExternalPlayerButton from './ExternalPlayerButton';
import { motion, AnimatePresence } from 'framer-motion';
import { getDeviceId } from '../lib/deviceIdentity';
import {
  heartbeatWatchRoom,
  joinWatchRoom,
  leaveWatchRoom,
  leaveWatchRoomKeepalive,
  postWatchRoomState,
  syncWatchRoom
} from '../lib/roomsApi';

const STREAM_BASE = import.meta.env.VITE_STREAM_BASE || '/stream';
const ROOM_DRIFT_SEC = 2.5;

const sessionKey = (mediaId, resolution) => {
  const safeId = String(mediaId).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeRes = String(resolution || '720').replace(/[^a-zA-Z0-9]/g, '');
  return `${safeId}_${safeRes}`;
};

const qualityLabel = (q) => {
  if (q === 'original') return 'Original';
  if (q === 'transmux') return 'Remux';
  return `${q}p`;
};

const LANG_NAMES = {
  eng: 'English', en: 'English', hin: 'Hindi', spa: 'Spanish', fre: 'French', fra: 'French',
  ger: 'German', deu: 'German', ita: 'Italian', jpn: 'Japanese', kor: 'Korean',
  chi: 'Chinese', zho: 'Chinese', rus: 'Russian', por: 'Portuguese', pol: 'Polish',
  ara: 'Arabic', dut: 'Dutch', nld: 'Dutch', swe: 'Swedish', tur: 'Turkish',
  tha: 'Thai', vie: 'Vietnamese', und: 'Unknown'
};

const parseVttTime = (value) => {
  const parts = value.trim().split(':');
  if (parts.length === 3) return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + parseFloat(parts[2]);
  if (parts.length === 2) return Number(parts[0]) * 60 + parseFloat(parts[1]);
  return parseFloat(value);
};

const parseVtt = (raw) => {
  const cues = [];
  const blocks = String(raw).replace(/\r/g, '').split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.split('\n').filter((line) => line.trim() !== '');
    const timeLine = lines.find((line) => line.includes('-->'));
    if (!timeLine) continue;
    const match = timeLine.match(/([\d:.]+)\s*-->\s*([\d:.]+)/);
    if (!match) continue;
    const idx = lines.indexOf(timeLine);
    const text = lines.slice(idx + 1).join('\n').replace(/<[^>]+>/g, '').trim();
    if (!text) continue;
    cues.push({ start: parseVttTime(match[1]), end: parseVttTime(match[2]), text });
  }
  return cues;
};

const subtitleLabel = (sub) => {
  const known = sub.language && sub.language !== 'und' ? LANG_NAMES[sub.language] : '';
  if (sub.source === 'file' && !known) {
    if (!sub.title || sub.title === 'External') return 'Subtitles';
    return sub.title;
  }
  const lang = known || sub.language || 'Unknown';
  let extra = sub.title || '';
  if (extra.length > 36 || /1080p|WEBRip|GalaxyRG|x264|x265/i.test(extra)) extra = '';
  if (/^sdh$/i.test(sub.title || '')) extra = 'SDH';
  const base = extra ? `${lang} (${extra})` : lang;
  if (!sub.supported) return `${base} (image — not supported)`;
  return base;
};

const cueAt = (cues, time) => {
  for (let i = 0; i < cues.length; i += 1) {
    if (time >= cues[i].start && time < cues[i].end) return cues[i].text;
  }
  return '';
};

const formatTime = (timeInSeconds) => {
  if (isNaN(timeInSeconds) || timeInSeconds === Infinity) return '00:00';
  const hours = Math.floor(timeInSeconds / 3600);
  const minutes = Math.floor((timeInSeconds % 3600) / 60);
  const seconds = Math.floor(timeInSeconds % 60);
  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  }
  return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
};

export default function Player() {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const roomCode = (searchParams.get('room') || '').trim().toUpperCase();
  const navigate = useNavigate();
  const videoRef = useRef(null);
  const containerRef = useRef(null);
  const lastTapRef = useRef({ time: 0, zone: '' });
  const hlsRef = useRef(null);
  const pendingSeekRef = useRef(null);
  const offsetTimeRef = useRef(0);
  const qualityRef = useRef('');
  const hlsRestartTimer = useRef(null);
  const hlsGenRef = useRef(0);
  const hlsFatalRetries = useRef(0);
  const roomCodeRef = useRef(roomCode);
  const isHostRef = useRef(false);
  const applyingRemoteRef = useRef(false);
  const lastSyncAtRef = useRef(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [roomSnapshot, setRoomSnapshot] = useState(null);
  const [roomError, setRoomError] = useState('');
  const [roomClosed, setRoomClosed] = useState('');
  const [isRoomHost, setIsRoomHost] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [showRoomMembers, setShowRoomMembers] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);

  roomCodeRef.current = roomCode;

  useEffect(() => {
    return () => {
      if (hlsRestartTimer.current) clearTimeout(hlsRestartTimer.current);
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.removeAttribute('src');
        videoRef.current.load();
      }
    };
  }, []);
  
  const [isPlaying, setIsPlaying] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [quality, setQuality] = useState('');
  const [playMode, setPlayMode] = useState('');
  const [showQualityMenu, setShowQualityMenu] = useState(false);
  const [isBuffering, setIsBuffering] = useState(true);
  
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [offsetTime, setOffsetTime] = useState(0);
  const [isSeeking, setIsSeeking] = useState(false);

  // Volume
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [videoUrl, setVideoUrl] = useState('');
  const [subtitles, setSubtitles] = useState([]);
  const [activeSubtitle, setActiveSubtitle] = useState(null);
  const [showSubtitleMenu, setShowSubtitleMenu] = useState(false);
  const [subtitleCues, setSubtitleCues] = useState([]);

  const controlsTimeout = useRef(null);

  const HLS_SEEK_SLACK = 10;

  const applyOffset = (seconds) => {
    const t = Math.max(0, seconds || 0);
    offsetTimeRef.current = t;
    setOffsetTime(t);
  };

  const absTime = () => offsetTimeRef.current + (videoRef.current?.currentTime || 0);

  const bufferedAbsEnd = () => {
    const video = videoRef.current;
    if (!video?.buffered?.length) return offsetTimeRef.current;
    return offsetTimeRef.current + video.buffered.end(video.buffered.length - 1);
  };

  const getVideoSrc = (qual, start = 0) => {
    if (qual === 'original') {
      return `${STREAM_BASE}?id=${id}&resolution=original`;
    }
    const key = sessionKey(id, qual);
    const startSec = Math.floor(Math.max(0, start || 0));
    return `${STREAM_BASE}/hls/${key}/index.m3u8?id=${encodeURIComponent(id)}&resolution=${encodeURIComponent(qual)}&start=${startSec}&n=${Date.now()}`;
  };

  const flushHlsRestart = (qual, start) => {
    const startSec = Math.floor(Math.max(0, start || 0));
    applyOffset(startSec);
    pendingSeekRef.current = 0;
    setIsBuffering(true);
    setVideoUrl(getVideoSrc(qual, startSec));
  };

  const scheduleHlsRestart = (qual, start, immediate = false) => {
    const startSec = Math.floor(Math.max(0, start || 0));
    applyOffset(startSec);
    pendingSeekRef.current = 0;
    setIsBuffering(true);
    if (hlsRestartTimer.current) clearTimeout(hlsRestartTimer.current);
    if (immediate) {
      flushHlsRestart(qual, startSec);
      return;
    }
    hlsRestartTimer.current = setTimeout(() => {
      flushHlsRestart(qual, startSec);
    }, 400);
  };

  const seekTo = (nextAbs) => {
    const target = Math.max(0, Math.min(nextAbs, duration || nextAbs));
    setCurrentTime(target);
    if (!videoRef.current) return;
    const qual = qualityRef.current || quality;

    if (qual === 'original') {
      if (hlsRestartTimer.current) clearTimeout(hlsRestartTimer.current);
      videoRef.current.currentTime = target;
      return;
    }

    const windowStart = offsetTimeRef.current;
    const windowEnd = bufferedAbsEnd();
    if (target >= windowStart - 1 && target <= windowEnd + HLS_SEEK_SLACK) {
      if (hlsRestartTimer.current) clearTimeout(hlsRestartTimer.current);
      videoRef.current.currentTime = Math.max(0, target - windowStart);
      return;
    }

    scheduleHlsRestart(qual, target);
  };

  const publishRoomState = async (overrides = {}) => {
    const code = roomCodeRef.current;
    if (!code || !isHostRef.current || applyingRemoteRef.current) return;
    const video = videoRef.current;
    const playing = typeof overrides.playing === 'boolean'
      ? overrides.playing
      : !!(video && !video.paused);
    const positionMs = Number.isFinite(overrides.positionMs)
      ? overrides.positionMs
      : Math.floor(absTime() * 1000);
    try {
      const snap = await postWatchRoomState(code, { playing, positionMs });
      setRoomSnapshot(snap);
    } catch (err) {
      if (err.status === 404 || err.status === 403) {
        setRoomClosed(err.message || 'Room ended');
      }
    }
  };

  const publishRoomStateRef = useRef(publishRoomState);
  publishRoomStateRef.current = publishRoomState;

  const expectedRoomTime = (snap) => {
    let sec = (snap.positionMs || 0) / 1000;
    if (snap.playing) {
      const lag = Math.max(0, ((snap.serverNow || Date.now()) - (snap.updatedAt || Date.now())) / 1000);
      sec += lag;
    }
    return sec;
  };

  const applyPlaybackSnapshot = (snap, { force = false } = {}) => {
    if (!snap || applyingRemoteRef.current) return;
    const video = videoRef.current;
    if (!video) return;

    const isSync = force || (snap.syncAt && snap.syncAt > lastSyncAtRef.current);
    if (!isSync && isHostRef.current) return;

    if (snap.syncAt && snap.syncAt > lastSyncAtRef.current) {
      lastSyncAtRef.current = snap.syncAt;
    }

    const target = isSync
      ? Math.max(0, (snap.positionMs || 0) / 1000)
      : expectedRoomTime(snap);
    const drift = Math.abs(absTime() - target);
    const shouldSeek = isSync || (snap.playing ? drift > ROOM_DRIFT_SEC : drift > 0.75);

    applyingRemoteRef.current = true;
    if (shouldSeek) seekTo(target);

    if (snap.playing && video.paused) {
      video.play().catch(() => {});
    } else if (!snap.playing && !video.paused) {
      video.pause();
    }

    window.setTimeout(() => {
      applyingRemoteRef.current = false;
    }, 400);
  };

  const applyPlaybackSnapshotRef = useRef(applyPlaybackSnapshot);
  applyPlaybackSnapshotRef.current = applyPlaybackSnapshot;

  useEffect(() => {
    if (!roomCode) return undefined;
    let cancelled = false;

    const boot = async () => {
      try {
        const room = await joinWatchRoom(roomCode);
        if (cancelled) return;
        const host = room.hostDeviceId === getDeviceId();
        isHostRef.current = host;
        setIsRoomHost(host);
        setRoomSnapshot(room);
        setRoomError('');
        setRoomClosed('');
        if (room.syncAt) lastSyncAtRef.current = room.syncAt;
        applyPlaybackSnapshotRef.current(room);
      } catch (err) {
        if (!cancelled) setRoomError(err.message || 'Could not join room');
      }
    };

    boot();

    return () => {
      cancelled = true;
    };
  }, [roomCode]);

  useEffect(() => {
    if (!roomCode) return undefined;
    const onPageHide = () => leaveWatchRoomKeepalive(roomCode);
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, [roomCode]);

  useEffect(() => {
    if (!roomCode || roomClosed || roomError) return undefined;

    const poll = async () => {
      try {
        const snap = await heartbeatWatchRoom(roomCode, {
          positionMs: Math.floor(absTime() * 1000)
        });
        setRoomSnapshot(snap);
        const host = snap.hostDeviceId === getDeviceId();
        isHostRef.current = host;
        setIsRoomHost(host);
        applyPlaybackSnapshotRef.current(snap);
      } catch (err) {
        if (err.status === 404 || err.status === 403) {
          setRoomClosed(err.message || 'Host left — room closed');
          setRoomSnapshot(null);
        }
      }
    };

    const pollId = window.setInterval(poll, 1000);
    const hostPublishId = window.setInterval(() => {
      if (!isHostRef.current) return;
      const video = videoRef.current;
      if (video && !video.paused) publishRoomStateRef.current({ playing: true });
    }, 2000);

    return () => {
      window.clearInterval(pollId);
      window.clearInterval(hostPublishId);
    };
  }, [roomCode, roomClosed, roomError]);

  useEffect(() => {
    const fetchMetadata = async () => {
      try {
        const res = await fetch(`/api/metadata?id=${id}`);
        const data = await res.json();
        if (data.duration) {
          setDuration(data.duration);
        }
        if (data.subtitles) {
          setSubtitles(data.subtitles);
        }
        setActiveSubtitle(null);
        setSubtitleCues([]);
        setPlayMode(data.playMode || '');
        let initQ = data.recommendedQuality || '720';
        if (initQ === '1080') initQ = '720';
        qualityRef.current = initQ;
        setQuality(initQ);
        setVideoUrl(getVideoSrc(initQ));
      } catch (err) {
        console.error('Failed to fetch metadata', err);
      }
    };
    fetchMetadata();
  }, [id]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !videoUrl) return undefined;

    const playFromPending = () => {
      if (pendingSeekRef.current != null && Number.isFinite(pendingSeekRef.current)) {
        video.currentTime = pendingSeekRef.current;
        pendingSeekRef.current = null;
      }
      video.play().catch(() => {});
    };

    if (quality === 'original') {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      video.src = videoUrl;
      playFromPending();
      return undefined;
    }

    if (Hls.isSupported()) {
      const gen = ++hlsGenRef.current;
      const hls = new Hls({
        enableWorker: true,
        maxBufferLength: 60,
        backBufferLength: 30,
        startPosition: 0
      });
      hlsRef.current = hls;
      hls.loadSource(videoUrl);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (gen !== hlsGenRef.current) return;
        hlsFatalRetries.current = 0;
        playFromPending();
      });
      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (gen !== hlsGenRef.current || !data?.fatal) return;
        console.error('HLS error', data.type, data.details);
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          hls.startLoad();
          return;
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
          return;
        }
        const qual = qualityRef.current;
        if (qual && qual !== 'original' && hlsFatalRetries.current < 2) {
          hlsFatalRetries.current += 1;
          scheduleHlsRestart(qual, offsetTimeRef.current, true);
        }
      });
      return () => {
        hlsGenRef.current += 1;
        hls.destroy();
        if (hlsRef.current === hls) hlsRef.current = null;
      };
    }

    video.src = videoUrl;
    playFromPending();
    return undefined;
  }, [videoUrl, quality]);

  useEffect(() => {
    const handleMouseMove = () => {
      setShowControls(true);
      resetControlsTimeout();
    };
    window.addEventListener('mousemove', handleMouseMove);
    return () => window.removeEventListener('mousemove', handleMouseMove);
  }, [isPlaying]);

  const resetControlsTimeout = () => {
    if (controlsTimeout.current) clearTimeout(controlsTimeout.current);
    controlsTimeout.current = setTimeout(() => {
      if (isPlaying) setShowControls(false);
    }, 3000);
  };

  const toggleFullscreen = async () => {
    if (!document.fullscreenElement) {
      if (containerRef.current?.requestFullscreen) {
        await containerRef.current.requestFullscreen();
        if (window.screen && window.screen.orientation && window.screen.orientation.lock) {
          try {
            await window.screen.orientation.lock('landscape');
          } catch (e) {
            console.log('Orientation lock failed:', e);
          }
        }
      }
    } else {
      if (document.exitFullscreen) {
        if (window.screen && window.screen.orientation && window.screen.orientation.unlock) {
          window.screen.orientation.unlock();
        }
        await document.exitFullscreen();
      }
    }
  };

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowRight') {
        skip(10);
      } else if (e.code === 'ArrowLeft') {
        skip(-10);
      } else if (e.key === 'f' || e.key === 'F') {
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isPlaying, currentTime, duration, quality]);


  const handleDesktopClick = (e) => {
    togglePlay();
  };

  const handleDesktopDoubleClick = (e) => {
    toggleFullscreen();
  };

  const handleMobileTouch = (e) => {
    e.preventDefault();
    const zone = e.target.getAttribute('data-zone') || 'center';
    const now = Date.now();
    const DOUBLE_TAP_DELAY = 300;

    if (now - lastTapRef.current.time < DOUBLE_TAP_DELAY && lastTapRef.current.zone === zone) {
      if (zone === 'left') skip(-10);
      else if (zone === 'right') skip(10);
      else togglePlay();
      lastTapRef.current = { time: 0, zone: '' };
    } else {
      lastTapRef.current = { time: now, zone };
      setTimeout(() => {
        if (lastTapRef.current.time === now) {
          setShowControls(prev => !prev);
        }
      }, DOUBLE_TAP_DELAY + 10);
    }
  };


  useEffect(() => {
    if (activeSubtitle === null) {
      setSubtitleCues([]);
      return undefined;
    }
    const selected = subtitles.find((s) => s.index === activeSubtitle);
    if (!selected?.supported) {
      setSubtitleCues([]);
      return undefined;
    }
    let cancelled = false;
    fetch(`/api/subtitle?id=${encodeURIComponent(id)}&index=${encodeURIComponent(activeSubtitle)}`)
      .then((res) => {
        if (!res.ok) throw new Error('subtitle fetch failed');
        return res.text();
      })
      .then((text) => {
        if (!cancelled) setSubtitleCues(parseVtt(text));
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled) setSubtitleCues([]);
      });
    return () => {
      cancelled = true;
    };
  }, [id, activeSubtitle, subtitles]);

  const togglePlay = () => {
    if (roomCode && !isRoomHost) return;
    if (videoRef.current.paused) {
      videoRef.current.play();
    } else {
      videoRef.current.pause();
    }
  };

  const handleTimeUpdate = () => {
    if (!isSeeking && videoRef.current) {
      setCurrentTime(offsetTimeRef.current + videoRef.current.currentTime);
    }
  };

  const handleLoadedMetadata = () => {
    if (quality === 'original' && videoRef.current.duration && videoRef.current.duration !== Infinity) {
      setDuration(videoRef.current.duration);
    }
    videoRef.current.volume = volume;
    videoRef.current.muted = isMuted;
  };

  const handleSeekChange = (e) => {
    setIsSeeking(true);
    const newTime = parseFloat(e.target.value);
    setCurrentTime(newTime);
  };

  const handleSeekMouseUp = (e) => {
    setIsSeeking(false);
    if (roomCode && !isRoomHost) return;
    const next = parseFloat(e.target.value);
    seekTo(next);
    if (roomCode && isRoomHost) {
      publishRoomState({
        playing: !!(videoRef.current && !videoRef.current.paused),
        positionMs: Math.floor(next * 1000)
      });
    }
  };

  const changeQuality = (newQuality) => {
    if (newQuality === quality) return;
    const at = absTime();
    qualityRef.current = newQuality;
    setQuality(newQuality);
    setShowQualityMenu(false);
    if (hlsRestartTimer.current) clearTimeout(hlsRestartTimer.current);
    if (newQuality === 'original') {
      applyOffset(0);
      pendingSeekRef.current = at;
      setIsBuffering(true);
      setVideoUrl(getVideoSrc(newQuality));
      return;
    }
    scheduleHlsRestart(newQuality, at, true);
  };

  const skip = (amount) => {
    if (roomCode && !isRoomHost) return;
    const next = absTime() + amount;
    seekTo(next);
    if (roomCode && isRoomHost) {
      publishRoomState({
        playing: !!(videoRef.current && !videoRef.current.paused),
        positionMs: Math.floor(next * 1000)
      });
    }
  };

  const leaveRoomAndExit = async () => {
    if (roomCode) await leaveWatchRoom(roomCode);
    navigate('/');
  };

  const syncRoomToLaggard = async () => {
    if (!roomCode || syncBusy) return;
    setSyncBusy(true);
    try {
      // Push our playhead first so the server can pick a true laggard.
      await heartbeatWatchRoom(roomCode, {
        positionMs: Math.floor(absTime() * 1000)
      });
      const snap = await syncWatchRoom(roomCode);
      setRoomSnapshot(snap);
      applyPlaybackSnapshotRef.current(snap, { force: true });
      if (isHostRef.current) {
        await publishRoomState({
          playing: snap.playing,
          positionMs: snap.positionMs
        });
      }
    } catch (err) {
      if (err.status === 404 || err.status === 403) {
        setRoomClosed(err.message || 'Room ended');
      } else {
        setRoomError(err.message || 'Sync failed');
      }
    } finally {
      setSyncBusy(false);
    }
  };

  const copyRoomCode = async () => {
    if (!roomCode) return;
    try {
      await navigator.clipboard.writeText(roomCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1500);
    } catch {
      // ignore
    }
  };

  const handleVolumeChange = (e) => {
    const val = parseFloat(e.target.value);
    setVolume(val);
    videoRef.current.volume = val;
    if (val > 0 && isMuted) {
      setIsMuted(false);
      videoRef.current.muted = false;
    }
  };

  const toggleMute = () => {
    const newMuted = !isMuted;
    setIsMuted(newMuted);
    videoRef.current.muted = newMuted;
  };

  return (
    <div ref={containerRef} className="relative w-screen h-screen bg-black overflow-hidden group">
      <video
        ref={videoRef}
        className="w-full h-full"
        onPlay={() => {
          setIsPlaying(true);
          if (roomCode && isHostRef.current && !applyingRemoteRef.current) {
            publishRoomState({ playing: true });
          }
        }}
        onPause={() => {
          setIsPlaying(false);
          if (roomCode && isHostRef.current && !applyingRemoteRef.current) {
            publishRoomState({ playing: false });
          }
        }}
        onTimeUpdate={handleTimeUpdate}
        onLoadedMetadata={handleLoadedMetadata}
        onWaiting={() => setIsBuffering(true)}
        onPlaying={() => setIsBuffering(false)}
        onCanPlay={() => {
          setIsBuffering(false);
        }}
        autoPlay
      />
      {!!cueAt(subtitleCues, currentTime) && (
        <div
          className={`absolute left-0 right-0 z-[15] pointer-events-none flex justify-center px-6 md:px-16 ${showControls ? 'bottom-28' : 'bottom-12'}`}
        >
          <p className="player-cue text-center text-lg md:text-2xl font-semibold text-white max-w-4xl whitespace-pre-line leading-snug">
            {cueAt(subtitleCues, currentTime)}
          </p>
        </div>
      )}

      {roomCode && (
        <div className="absolute left-3 top-1/2 -translate-y-1/2 z-30 pointer-events-auto flex items-start gap-2 group/room">
          <div className={`flex flex-col items-stretch gap-2 bg-black/70 border border-gray-700/80 rounded-2xl px-2.5 py-3 backdrop-blur-md shadow-xl w-[4.75rem] transition-opacity duration-200 group-hover/room:opacity-100 ${showRoomMembers || roomError || roomClosed ? 'opacity-100' : 'opacity-35'}`}>
            <div className="flex flex-col items-center gap-1 text-center">
              <Users size={16} className="text-brand-red" />
              <span className="text-[10px] font-semibold uppercase tracking-wide text-gray-400 leading-tight">
                {isRoomHost ? 'Host' : 'Guest'}
              </span>
            </div>
            <button
              type="button"
              onClick={copyRoomCode}
              className="font-mono font-bold tracking-widest text-white text-xs hover:text-brand-red transition flex flex-col items-center gap-1 py-1"
              title="Copy room code"
            >
              <span className="break-all leading-tight">{roomCode}</span>
              {copiedCode ? <Check size={12} className="text-green-400" /> : <Copy size={12} className="text-gray-400" />}
            </button>
            <button
              type="button"
              onClick={() => setShowRoomMembers((v) => !v)}
              className="text-[11px] text-gray-300 hover:text-white py-1 rounded-lg bg-white/5"
              title="Members"
            >
              {roomSnapshot?.memberCount || 1} in
            </button>
            <button
              type="button"
              onClick={syncRoomToLaggard}
              disabled={syncBusy}
              className="text-gray-300 hover:text-brand-red transition flex flex-col items-center gap-0.5 py-1 disabled:opacity-50"
              title="Sync to whoever is furthest behind"
            >
              <RefreshCw size={16} className={syncBusy ? 'animate-spin' : ''} />
              <span className="text-[10px] font-semibold uppercase tracking-wide">Sync</span>
            </button>
            <button
              type="button"
              onClick={leaveRoomAndExit}
              className="text-gray-300 hover:text-red-400 transition flex justify-center py-1"
              title="Leave room"
            >
              <LogOut size={16} />
            </button>
          </div>
          {(showRoomMembers || roomError || roomClosed) && (
            <div className="bg-gray-950/95 border border-gray-800 rounded-xl p-3 min-w-[200px] max-w-[240px] shadow-2xl">
              {showRoomMembers && roomSnapshot?.members && (
                <>
                  <p className="text-[10px] uppercase tracking-wider text-gray-500 mb-2 font-semibold">In this room</p>
                  <ul className="space-y-1 mb-2">
                    {roomSnapshot.members.map((m) => (
                      <li key={m.deviceId} className="text-sm text-gray-200 flex justify-between gap-3">
                        <span className="truncate">{m.name}</span>
                        {m.isHost && <span className="text-brand-red text-xs font-bold">HOST</span>}
                      </li>
                    ))}
                  </ul>
                  <p className="text-[11px] text-gray-500 mb-2">
                    Sync jumps everyone to the furthest-behind viewer.
                    {!isRoomHost ? ' Host still owns play, pause, and seek.' : ''}
                  </p>
                </>
              )}
              {roomError && <p className="text-sm text-red-400">{roomError}</p>}
              {roomClosed && (
                <div className="text-sm text-amber-200">
                  <p>{roomClosed}</p>
                  <button type="button" onClick={() => navigate('/')} className="underline mt-1 text-white">
                    Back to library
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Touch / Click Zones */}
      <div 
        className="absolute inset-0 z-0 flex"
        onClick={handleDesktopClick}
        onDoubleClick={handleDesktopDoubleClick}
        onTouchEnd={handleMobileTouch}
      >
        <div className="w-1/3 h-full" data-zone="left" />
        <div className="w-1/3 h-full" data-zone="center" />
        <div className="w-1/3 h-full" data-zone="right" />
      </div>

      {isBuffering && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
          <div className="w-16 h-16 border-4 border-white/20 border-t-brand-red rounded-full animate-spin"></div>
        </div>
      )}

      {/* Controls Overlay */}
      <AnimatePresence>
        {showControls && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 z-20 flex flex-col justify-between pointer-events-none"
          >
            {/* Top Bar */}
            <div className="flex justify-between items-center p-6 bg-gradient-to-b from-black/70 to-transparent pointer-events-auto">
              <button
                onClick={async () => {
                  if (roomCode) await leaveWatchRoom(roomCode);
                  navigate(-1);
                }}
                className="text-white hover:text-gray-300 transition"
              >
                <ArrowLeft size={32} />
              </button>
              
              <div className="flex items-center space-x-6">
                <ExternalPlayerButton mediaId={id} variant="plain" />

                {/* Subtitles Menu */}
                <div className="relative">
                  <button 
                    onClick={() => {
                      setShowSubtitleMenu(!showSubtitleMenu);
                      setShowQualityMenu(false);
                    }}
                    className={`text-white hover:text-brand-red flex items-center space-x-2 transition ${activeSubtitle !== null ? 'text-brand-red' : ''}`}
                  >
                    <MessageSquare size={24} />
                  </button>
                  
                  {showSubtitleMenu && (
                    <div className="absolute top-full right-0 mt-4 bg-gray-900 rounded-lg py-2 min-w-[220px] max-h-[60vh] overflow-y-auto shadow-2xl border border-gray-800">
                      <button
                        onClick={() => { setActiveSubtitle(null); setShowSubtitleMenu(false); }}
                        className={`block w-full text-left px-4 py-2 hover:bg-gray-800 transition ${activeSubtitle === null ? 'text-brand-red font-bold' : 'text-gray-200'}`}
                      >
                        Off
                      </button>
                      {subtitles.length === 0 && (
                        <p className="px-4 py-2 text-sm text-gray-500">No subtitle files</p>
                      )}
                      {subtitles.map(sub => (
                        <button
                          key={sub.index}
                          disabled={!sub.supported}
                          onClick={() => {
                            if (!sub.supported) return;
                            setActiveSubtitle(sub.index);
                            setShowSubtitleMenu(false);
                          }}
                          className={`block w-full text-left px-4 py-2 transition ${!sub.supported ? 'text-gray-500 cursor-not-allowed' : 'hover:bg-gray-800'} ${activeSubtitle === sub.index ? 'text-brand-red font-bold' : 'text-gray-200'}`}
                        >
                          {subtitleLabel(sub)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="relative">
                  <button 
                    onClick={() => {
                      setShowQualityMenu(!showQualityMenu);
                      setShowSubtitleMenu(false);
                    }}
                    className="text-white hover:text-gray-300 flex items-center space-x-2 transition"
                  >
                    <Settings size={24} />
                    <span className="uppercase text-sm font-semibold hidden sm:inline">{qualityLabel(quality)}</span>
                  </button>
                  
                  {showQualityMenu && (
                    <div className="absolute top-full right-0 mt-4 bg-gray-900 rounded-lg py-2 min-w-[120px] shadow-2xl border border-gray-800">
                      {(playMode === 'original' ? ['original', 'transmux', '720', '480'] : playMode === 'transmux' ? ['transmux', '720', '480'] : ['720', '480']).map(q => (
                        <button
                          key={q}
                          onClick={() => changeQuality(q)}
                          className={`block w-full text-left px-4 py-2 hover:bg-gray-800 transition ${quality === q ? 'text-brand-red font-bold' : 'text-gray-200'}`}
                        >
                          {qualityLabel(q)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                
                <button onClick={toggleFullscreen} className="text-white hover:text-brand-red transition">
                  {isFullscreen ? <Minimize size={24} /> : <Maximize size={24} />}
                </button>
              </div>
            </div>

            {/* Center Big Controls */}
            <div className="absolute inset-0 flex items-center justify-center space-x-8 md:space-x-16 pointer-events-none">
              <button
                onClick={() => skip(-10)}
                disabled={!!roomCode && !isRoomHost}
                className="text-white hover:text-gray-300 transition pointer-events-auto bg-black/40 rounded-full p-3 md:p-4 hover:scale-110 active:scale-90 disabled:opacity-40 disabled:hover:scale-100"
              >
                <SkipBack size={32} />
              </button>
              <button
                onClick={togglePlay}
                disabled={!!roomCode && !isRoomHost}
                className="text-white hover:text-brand-red transition pointer-events-auto bg-black/40 rounded-full p-4 md:p-6 hover:scale-110 active:scale-90 disabled:opacity-40 disabled:hover:scale-100"
              >
                {isPlaying ? <Pause size={48} /> : <Play size={48} fill="white" />}
              </button>
              <button
                onClick={() => skip(10)}
                disabled={!!roomCode && !isRoomHost}
                className="text-white hover:text-gray-300 transition pointer-events-auto bg-black/40 rounded-full p-3 md:p-4 hover:scale-110 active:scale-90 disabled:opacity-40 disabled:hover:scale-100"
              >
                <SkipForward size={32} />
              </button>
            </div>

            {/* Bottom Bar */}
            <div className="p-6 bg-gradient-to-t from-black/90 via-black/50 to-transparent pointer-events-auto flex flex-col space-y-4 z-10">
              
              {/* Seekbar */}
              <div className="flex items-center space-x-4 w-full">
                <span className="text-sm font-medium text-white">{formatTime(currentTime)}</span>
                <input
                  type="range"
                  min="0"
                  max={duration || 100}
                  value={currentTime}
                  onChange={handleSeekChange}
                  onMouseUp={handleSeekMouseUp}
                  onTouchEnd={handleSeekMouseUp}
                  className="flex-1 h-1 bg-gray-600 rounded-lg appearance-none cursor-pointer accent-brand-red disabled:opacity-50"
                  disabled={!duration || (!!roomCode && !isRoomHost)}
                />
                <span className="text-sm font-medium text-gray-300">{formatTime(duration)}</span>
              </div>

              {/* Volume (Desktop Only) */}
              <div className="hidden md:flex items-center space-x-2 group/vol w-32">
                <button onClick={toggleMute} className="text-white hover:text-gray-300 transition">
                  {isMuted || volume === 0 ? <VolumeX size={24} /> : <Volume2 size={24} />}
                </button>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={isMuted ? 0 : volume}
                  onChange={handleVolumeChange}
                  className="w-0 overflow-hidden group-hover/vol:w-24 transition-all duration-300 h-1 bg-gray-600 rounded-lg appearance-none cursor-pointer accent-brand-red"
                />
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
