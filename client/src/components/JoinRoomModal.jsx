import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Plus, Search, Users, X } from 'lucide-react';
import { ensureDisplayName, getDisplayName, setDisplayName } from '../lib/deviceIdentity';
import { createWatchRoom, joinWatchRoom } from '../lib/roomsApi';

const flattenPlayable = (library) => {
  const items = [];
  for (const movie of library?.movies || []) {
    items.push({
      id: movie.id,
      title: movie.title || movie.originalTitle || 'Movie',
      kind: 'Movie',
      posterPath: movie.posterPath
    });
  }
  for (const show of library?.shows || []) {
    for (const ep of show.episodes || []) {
      const epTitle = ep.title || ep.originalTitle || `Episode ${ep.episode}`;
      items.push({
        id: ep.id,
        title: `${show.title} · S${String(ep.season).padStart(2, '0')}E${String(ep.episode).padStart(2, '0')} · ${epTitle}`,
        kind: 'Episode',
        posterPath: show.posterPath
      });
    }
  }
  for (const item of library?.marvel || []) {
    if (item.type === 'tv') {
      for (const ep of item.episodes || []) {
        const epTitle = ep.title || ep.originalTitle || `Episode ${ep.episode}`;
        items.push({
          id: ep.id,
          title: `${item.title} · S${String(ep.season).padStart(2, '0')}E${String(ep.episode).padStart(2, '0')} · ${epTitle}`,
          kind: 'Marvel',
          posterPath: item.posterPath
        });
      }
    } else {
      items.push({
        id: item.id,
        title: item.title || item.originalTitle || 'Movie',
        kind: 'Marvel',
        posterPath: item.posterPath
      });
    }
  }
  return items;
};

export default function JoinRoomModal({ open, onClose, onJoined, library }) {
  const [step, setStep] = useState('choose'); // choose | join | create
  const [code, setCode] = useState('');
  const [name, setName] = useState(() => getDisplayName() || ensureDisplayName());
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setStep('choose');
    setCode('');
    setQuery('');
    setSelected(null);
    setError('');
    setBusy(false);
    setName(getDisplayName() || ensureDisplayName());
  }, [open]);

  const playable = useMemo(() => flattenPlayable(library), [library]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return playable.slice(0, 40);
    return playable
      .filter((item) => item.title.toLowerCase().includes(q))
      .slice(0, 40);
  }, [playable, query]);

  if (!open) return null;

  const goBack = () => {
    setError('');
    setStep('choose');
  };

  const submitJoin = async (e) => {
    e.preventDefault();
    const cleaned = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleaned.length < 4) {
      setError('Enter the 4-character room code');
      return;
    }
    setBusy(true);
    setError('');
    try {
      setDisplayName(name);
      const room = await joinWatchRoom(cleaned);
      onJoined?.(room);
      onClose?.();
    } catch (err) {
      setError(err.message || 'Could not join room');
    } finally {
      setBusy(false);
    }
  };

  const submitCreate = async (e) => {
    e.preventDefault();
    if (!selected?.id) {
      setError('Pick a title to watch together');
      return;
    }
    setBusy(true);
    setError('');
    try {
      setDisplayName(name);
      const room = await createWatchRoom({
        mediaId: selected.id,
        title: selected.title
      });
      onJoined?.(room);
      onClose?.();
    } catch (err) {
      setError(err.message || 'Could not create room');
    } finally {
      setBusy(false);
    }
  };

  const title =
    step === 'join' ? 'Join a room' : step === 'create' ? 'Create a room' : 'Watch together';
  const subtitle =
    step === 'choose'
      ? 'No account — this browser gets an anonymous id.'
      : step === 'join'
        ? 'Enter the host’s 4-character code.'
        : 'You become the host. Guests follow your playhead.';

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
      <div className="w-full max-w-md bg-gray-950 border border-gray-800 rounded-2xl shadow-2xl p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between mb-5">
          <div>
            <div className="flex items-center gap-2 text-brand-red mb-1">
              <Users size={20} />
              <span className="text-xs font-bold uppercase tracking-wider">Watch together</span>
            </div>
            <div className="flex items-center gap-2">
              {step !== 'choose' && (
                <button
                  type="button"
                  onClick={goBack}
                  className="text-gray-400 hover:text-white transition p-0.5"
                  aria-label="Back"
                >
                  <ArrowLeft size={20} />
                </button>
              )}
              <h2 className="text-2xl font-extrabold text-white">{title}</h2>
            </div>
            <p className="text-sm text-gray-400 mt-1">{subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-400 hover:text-white transition p-1"
            aria-label="Close"
          >
            <X size={22} />
          </button>
        </div>

        {step === 'choose' && (
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => setStep('create')}
              className="w-full flex items-center gap-4 bg-brand-red hover:bg-red-600 text-white rounded-xl px-4 py-4 text-left transition"
            >
              <span className="w-11 h-11 rounded-full bg-black/20 flex items-center justify-center shrink-0">
                <Plus size={22} />
              </span>
              <span>
                <span className="block font-bold text-lg">Create a room</span>
                <span className="block text-sm text-white/80">Pick a title and share the code</span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => setStep('join')}
              className="w-full flex items-center gap-4 bg-gray-900 hover:bg-gray-800 border border-gray-700 text-white rounded-xl px-4 py-4 text-left transition"
            >
              <span className="w-11 h-11 rounded-full bg-white/5 flex items-center justify-center shrink-0">
                <Users size={22} />
              </span>
              <span>
                <span className="block font-bold text-lg">Join a room</span>
                <span className="block text-sm text-gray-400">Enter a code from the host</span>
              </span>
            </button>
          </div>
        )}

        {step === 'join' && (
          <form onSubmit={submitJoin} className="space-y-4">
            <label className="block">
              <span className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Room code</span>
              <input
                autoFocus
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                maxLength={6}
                placeholder="e.g. K7MQ"
                className="mt-1 w-full bg-gray-900 border border-gray-700 rounded-xl px-4 py-3 text-white text-2xl tracking-[0.35em] font-bold uppercase focus:outline-none focus:ring-2 focus:ring-brand-red"
              />
            </label>

            <label className="block">
              <span className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Display name</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={32}
                className="mt-1 w-full bg-gray-900 border border-gray-700 rounded-xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-brand-red"
              />
            </label>

            {error && <p className="text-sm text-red-400">{error}</p>}

            <button
              type="submit"
              disabled={busy}
              className="w-full bg-brand-red hover:bg-red-600 disabled:opacity-60 text-white font-bold py-3 rounded-xl transition"
            >
              {busy ? 'Joining…' : 'Join room'}
            </button>
          </form>
        )}

        {step === 'create' && (
          <form onSubmit={submitCreate} className="space-y-4">
            <label className="block">
              <span className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Display name</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={32}
                className="mt-1 w-full bg-gray-900 border border-gray-700 rounded-xl px-4 py-3 text-white focus:outline-none focus:ring-2 focus:ring-brand-red"
              />
            </label>

            <div>
              <span className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Title</span>
              <div className="relative mt-1 mb-2">
                <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" />
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search movies or episodes…"
                  className="w-full bg-gray-900 border border-gray-700 rounded-xl pl-9 pr-3 py-2.5 text-white focus:outline-none focus:ring-2 focus:ring-brand-red"
                />
              </div>
              <div className="max-h-56 overflow-y-auto rounded-xl border border-gray-800 divide-y divide-gray-800">
                {filtered.length === 0 ? (
                  <p className="px-3 py-4 text-sm text-gray-500">No titles match.</p>
                ) : (
                  filtered.map((item) => {
                    const active = selected?.id === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setSelected(item)}
                        className={`w-full text-left px-3 py-2.5 transition ${
                          active ? 'bg-brand-red/20 text-white' : 'bg-gray-950 hover:bg-gray-900 text-gray-200'
                        }`}
                      >
                        <span className="block text-sm font-semibold line-clamp-2">{item.title}</span>
                        <span className="text-[11px] uppercase tracking-wide text-gray-500">{item.kind}</span>
                      </button>
                    );
                  })
                )}
              </div>
              {selected && (
                <p className="mt-2 text-xs text-gray-400">
                  Selected: <span className="text-white font-medium">{selected.title}</span>
                </p>
              )}
            </div>

            {error && <p className="text-sm text-red-400">{error}</p>}

            <button
              type="submit"
              disabled={busy || !selected}
              className="w-full bg-brand-red hover:bg-red-600 disabled:opacity-60 text-white font-bold py-3 rounded-xl transition"
            >
              {busy ? 'Creating…' : 'Create room'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
