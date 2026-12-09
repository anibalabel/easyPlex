import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Pencil,
  Trash2,
  Star,
  ArrowUp,
  ArrowDown,
  Sparkles,
  Eraser,
  Search,
  Database,
  Loader2,
  X,
  CheckCircle2,
  Film,
} from 'lucide-react';
import api, { getErrorMessage, resolveMediaImage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { useConfirm } from '../../contexts/ConfirmContext';
import Modal from '../../components/shared/Modal';
import ImageInput from '../../components/shared/ImageInput';

const TYPE_OPTIONS = ['Movie', 'Serie', 'Anime', 'Streaming', 'Custom'];

const TYPE_BADGE_MAP = {
  movie: 'bg-indigo-500/15 text-indigo-400 border-indigo-500/25',
  serie: 'bg-violet-500/15 text-violet-400 border-violet-500/25',
  anime: 'bg-pink-500/15 text-pink-400 border-pink-500/25',
  streaming: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/25',
  livetv: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/25',
  custom: 'bg-cyan-500/15 text-cyan-400 border-cyan-500/25',
};

function normalizeFeaturedType(value) {
  const lower = String(value || '').trim().toLowerCase();
  if (lower === 'movie') return 'Movie';
  if (lower === 'serie' || lower === 'series') return 'Serie';
  if (lower === 'anime') return 'Anime';
  if (lower === 'streaming' || lower === 'livetv' || lower === 'live tv') return 'Streaming';
  if (lower === 'custom') return 'Custom';
  return 'Movie';
}

function typeBadgeClass(type) {
  return TYPE_BADGE_MAP[String(type || '').trim().toLowerCase()] || 'bg-slate-500/15 text-slate-400 border-slate-500/25';
}

const emptyFeatured = (position = 1) => ({
  title: '',
  featured_id: '',
  type: 'Movie',
  position,
  genre: '',
  quality: '',
  release_date: '',
  vote_average: '',
  overview: '',
  poster_path: '',
  backdrop_path: '',
  backdrop_path_tv: '',
  backgroundvideo: '',
  premuim: 0,
  enable_miniposter: 0,
  miniposter: '',
  custom: 0,
  custom_link: '',
});

export default function FeaturedPage() {
  const [items, setItems] = useState([]);
  const [tableFilter, setTableFilter] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(emptyFeatured());

  // DB content search autocomplete state (matches production FeaturedComponent)
  const [dbQuery, setDbQuery] = useState('');
  const [dbType, setDbType] = useState('all');
  const [dbResults, setDbResults] = useState([]);
  const [dbSearching, setDbSearching] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [loadedItem, setLoadedItem] = useState(null);

  const searchWrapRef = useRef(null);
  const searchSeqRef = useRef(0);

  const { toast } = useToast();
  const confirm = useConfirm();

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/admin/featured/data', { params: { per_page: 50 } });
      setItems(data?.data || []);
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  }, [toast]);

  useEffect(() => {
    load();
  }, [load]);

  const getNextAvailablePosition = useCallback(() => {
    const used = new Set(items.map((it) => Number(it.position)).filter((n) => Number.isFinite(n) && n > 0));
    for (let i = 1; i <= 20; i += 1) {
      if (!used.has(i)) return i;
    }
    const maxPos = used.size ? Math.max(...used) : 0;
    return maxPos + 1;
  }, [items]);

  const positionOptions = useMemo(() => {
    const occupantByPos = new Map();
    for (const it of items) {
      const p = Number(it.position);
      if (Number.isFinite(p) && p > 0 && Number(it.id) !== Number(form.id)) {
        occupantByPos.set(p, it.title);
      }
    }
    const maxSlot = Math.max(20, Number(form.position) || 0, ...occupantByPos.keys());
    const opts = [];
    for (let pos = 1; pos <= maxSlot; pos += 1) {
      opts.push({
        pos,
        occupiedBy: occupantByPos.get(pos) || null,
      });
    }
    return opts;
  }, [items, form.id, form.position]);

  const filteredItems = useMemo(() => {
    const q = tableFilter.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      const title = String(item.title || '').toLowerCase();
      const type = String(item.type || '').toLowerCase();
      const genre = String(item.genre || '').toLowerCase();
      const mediaId = String(item.featured_id || item.id || '').toLowerCase();
      return title.includes(q) || type.includes(q) || genre.includes(q) || mediaId.includes(q);
    });
  }, [items, tableFilter]);

  const fetchDbCatalog = useCallback(async (queryText, typeFilter) => {
    const seq = ++searchSeqRef.current;
    setDbSearching(true);
    try {
      const { data } = await api.get('/admin/search_featured', {
        params: { q: queryText.trim(), type: typeFilter, limit: 25 },
      });
      if (seq !== searchSeqRef.current) return;
      const list = Array.isArray(data?.search) ? data.search : Array.isArray(data) ? data : [];
      setDbResults(list);
    } catch (err) {
      if (seq === searchSeqRef.current) {
        toast.error(getErrorMessage(err, 'Database search failed'));
      }
    } finally {
      if (seq === searchSeqRef.current) {
        setDbSearching(false);
      }
    }
  }, [toast]);

  // Debounced DB search whenever modal is open in non-custom mode and dropdown is active or user types
  useEffect(() => {
    if (!modalOpen || Number(form.custom) === 1 || !dropdownOpen) return undefined;
    const timer = setTimeout(() => {
      fetchDbCatalog(dbQuery, dbType);
    }, 220);
    return () => clearTimeout(timer);
  }, [modalOpen, form.custom, dropdownOpen, dbQuery, dbType, fetchDbCatalog]);

  // Close search dropdown on outside click
  useEffect(() => {
    if (!dropdownOpen) return undefined;
    const handleOutside = (e) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [dropdownOpen]);

  const openCreateModal = () => {
    setForm(emptyFeatured(getNextAvailablePosition()));
    setDbQuery('');
    setDbType('all');
    setDbResults([]);
    setDropdownOpen(false);
    setLoadedItem(null);
    setModalOpen(true);
  };

  const openEditModal = (item) => {
    setForm({
      ...emptyFeatured(),
      ...item,
      type: normalizeFeaturedType(item.type),
      position: Number(item.position) || getNextAvailablePosition(),
      featured_id: item.featured_id ?? '',
      vote_average: item.vote_average ?? '',
      release_date: item.release_date || '',
      backdrop_path_tv: item.backdrop_path_tv || item.backdrop_path || '',
      backgroundvideo: item.backgroundvideo || '',
      premuim: Number(item.premuim) ? 1 : 0,
      enable_miniposter: Number(item.enable_miniposter) ? 1 : 0,
      custom: Number(item.custom) ? 1 : 0,
    });
    setDbQuery('');
    setDbType('all');
    setDbResults([]);
    setDropdownOpen(false);
    setLoadedItem(null);
    setModalOpen(true);
  };

  const handleSelectDbItem = (entry) => {
    const resolvedTitle = entry.title || entry.name || '';
    const resolvedType = normalizeFeaturedType(entry.type);
    const resolvedGenre = entry.genre || entry.genres?.[0]?.name || '';
    const resolvedQuality =
      entry.quality || entry.videos?.[0]?.server || entry.videos?.[0]?.quality || '';
    const resolvedBackdrop = entry.backdrop_path || '';
    const resolvedBackdropTv = entry.backdrop_path_tv || resolvedBackdrop || '';
    const resolvedPremium = Number(entry.premuim ?? entry.premium ?? entry.vip ?? 0) ? 1 : 0;

    setForm((prev) => ({
      ...prev,
      featured_id: entry.featured_id || entry.id || '',
      title: resolvedTitle,
      type: resolvedType,
      overview: entry.overview || '',
      poster_path: entry.poster_path || '',
      backdrop_path: resolvedBackdrop,
      backdrop_path_tv: resolvedBackdropTv,
      backgroundvideo: entry.backgroundvideo || '',
      genre: resolvedGenre,
      release_date: entry.release_date || entry.first_air_date || '',
      vote_average: entry.vote_average ?? '',
      quality: resolvedQuality,
      premuim: resolvedPremium,
      custom: 0,
    }));
    setDbQuery(resolvedTitle);
    setLoadedItem({ id: entry.featured_id || entry.id, title: resolvedTitle, type: resolvedType });
    setDropdownOpen(false);
    toast.success(`Loaded "${resolvedTitle}" (${resolvedType}) from database`);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!String(form.title || '').trim()) {
      toast.error('Title is required');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        ...form,
        title: String(form.title).trim(),
        type: Number(form.custom) ? 'Custom' : normalizeFeaturedType(form.type),
        backdrop_path_tv: form.backdrop_path_tv || form.backdrop_path || '',
      };
      if (form.id) {
        const { data } = await api.put(`/admin/featured/update/${form.id}`, { featured: payload });
        toast.success(data?.message || 'Featured item updated');
      } else {
        const { data } = await api.post('/admin/featured/store', { featured: payload });
        toast.success(data?.message || 'Featured item added');
      }
      setModalOpen(false);
      load();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item) => {
    const ok = await confirm({
      title: 'Delete Featured Item',
      message: `Remove "${item.title}" from the featured slider?`,
      confirmText: 'Delete',
    });
    if (!ok) return;
    try {
      await api.delete(`/admin/featured/destroy/${item.id}`);
      toast.success(`Removed "${item.title}"`);
      load();
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Star className="h-6 w-6 text-amber-500" /> Featured Slider
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Search Movies, Series, Animes or Live TV from the database to populate homepage slides.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={async () => {
              await api.post('/admin/featured/auto-populate');
              toast.success('Auto-populated featured items');
              load();
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-white"
          >
            <Sparkles className="h-3.5 w-3.5" /> Auto-Populate
          </button>
          <button
            type="button"
            onClick={async () => {
              const ok = await confirm({
                title: 'Clear Featured Items',
                message: 'Clear all featured items?',
                confirmText: 'Clear All',
              });
              if (!ok) return;
              await api.post('/admin/featured/clear-featured');
              load();
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs font-semibold text-rose-500"
          >
            <Eraser className="h-3.5 w-3.5" /> Clear All
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-sm font-semibold text-white"
          >
            <Plus className="h-4 w-4" /> Add Featured
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="search"
            value={tableFilter}
            onChange={(e) => setTableFilter(e.target.value)}
            placeholder="Filter by title, type, genre or Media ID..."
            className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 pl-9 pr-8 py-2 text-sm text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none"
          />
          {tableFilter && (
            <button
              type="button"
              onClick={() => setTableFilter('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <span className="text-xs text-slate-500 dark:text-slate-400">
          {filteredItems.length} of {items.length} featured item(s)
        </span>
      </div>

      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs uppercase text-slate-500">
            <tr>
              <th className="px-4 py-3">Pos</th>
              <th className="px-4 py-3">Title</th>
              <th className="px-4 py-3">Media ID</th>
              <th className="px-4 py-3">Type</th>
              <th className="px-4 py-3">Flags</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {filteredItems.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-xs text-slate-500">
                  {tableFilter ? 'No matching featured items.' : 'No featured entries yet.'}
                </td>
              </tr>
            ) : (
              filteredItems.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1">
                      <span className="font-bold text-indigo-500 w-7">#{item.position || '—'}</span>
                      <button
                        type="button"
                        onClick={async () => {
                          await api.post(`/admin/featured/move-up/${item.id}`);
                          load();
                        }}
                        className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800"
                        title="Move up"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await api.post(`/admin/featured/move-down/${item.id}`);
                          load();
                        }}
                        className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800"
                        title="Move down"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      {item.poster_path ? (
                        <img
                          src={resolveMediaImage(item.poster_path)}
                          alt={item.title}
                          className="h-12 w-9 rounded object-cover bg-slate-800 shrink-0"
                        />
                      ) : (
                        <div className="h-12 w-9 rounded bg-slate-200 dark:bg-slate-800 flex items-center justify-center text-slate-400 shrink-0">
                          <Film className="h-4 w-4" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="font-semibold truncate">{item.title}</p>
                        <p className="text-xs text-slate-500 truncate">
                          {[item.genre, item.release_date, item.quality, item.vote_average ? `★ ${item.vote_average}` : '']
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs font-mono text-slate-500">
                    {item.featured_id ? `#${item.featured_id}` : '—'}
                  </td>
                  <td className="px-4 py-3 text-xs">
                    <span className={`inline-flex items-center rounded-md border px-2 py-0.5 font-semibold ${typeBadgeClass(item.type)}`}>
                      {normalizeFeaturedType(item.type)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs space-x-1">
                    {Number(item.premuim) === 1 && (
                      <span className="rounded bg-amber-500/15 px-2 py-0.5 text-amber-500 font-semibold">VIP</span>
                    )}
                    {Number(item.enable_miniposter) === 1 && (
                      <span className="rounded bg-indigo-500/15 px-2 py-0.5 text-indigo-400 font-semibold">MiniPoster</span>
                    )}
                    {Number(item.custom) === 1 && (
                      <span className="rounded bg-cyan-500/15 px-2 py-0.5 text-cyan-500 font-semibold">Custom URL</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right space-x-1">
                    <button
                      type="button"
                      onClick={() => openEditModal(item)}
                      className="rounded-lg p-1.5 text-indigo-500 hover:bg-indigo-500/10"
                      title="Edit featured item"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(item)}
                      className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-500/10"
                      title="Delete featured item"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={form.id ? 'Edit Featured Item' : 'Add Featured Item'}
        subtitle="Search content from your database to auto-fill title, posters, genres, quality and details — or create a custom banner link."
        size="xl"
      >
        <form onSubmit={handleSave} className="space-y-5">
          {/* DB Content Search + Custom Mode Switch */}
          <div className="rounded-2xl border border-indigo-500/25 bg-indigo-500/5 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-indigo-500 dark:text-indigo-400 uppercase tracking-wider">
                <Database className="h-4 w-4" />
                Search Database Content
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={Boolean(Number(form.custom))}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setForm((prev) => ({
                      ...prev,
                      custom: checked ? 1 : 0,
                      type: checked ? 'Custom' : prev.type === 'Custom' ? 'Movie' : prev.type,
                    }));
                    if (checked) setDropdownOpen(false);
                  }}
                />
                Custom Redirect Link
              </label>
            </div>

            {!Number(form.custom) ? (
              <div ref={searchWrapRef} className="relative space-y-2">
                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                    <input
                      type="text"
                      value={dbQuery}
                      onFocus={() => setDropdownOpen(true)}
                      onChange={(e) => {
                        setDbQuery(e.target.value);
                        setDropdownOpen(true);
                      }}
                      placeholder="Search movie, series, anime or Live TV by name..."
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-14 py-2.5 text-sm text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none"
                    />
                    <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
                      {dbSearching && <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />}
                      {dbQuery && (
                        <button
                          type="button"
                          onClick={() => {
                            setDbQuery('');
                            setLoadedItem(null);
                            setDropdownOpen(true);
                          }}
                          className="text-slate-400 hover:text-slate-600 dark:hover:text-white"
                          title="Clear search"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                  <select
                    value={dbType}
                    onChange={(e) => {
                      setDbType(e.target.value);
                      setDropdownOpen(true);
                    }}
                    className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2.5 text-sm font-medium text-slate-800 dark:text-slate-200"
                  >
                    <option value="all">All Catalog</option>
                    <option value="Movie">Movies Only</option>
                    <option value="Serie">Series Only</option>
                    <option value="Anime">Animes Only</option>
                    <option value="Streaming">Live TV Only</option>
                  </select>
                </div>

                {loadedItem && (
                  <div className="flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      Auto-filled from DB: <strong>#{loadedItem.id}</strong> · {loadedItem.title} ({loadedItem.type})
                    </span>
                  </div>
                )}

                {dropdownOpen && (
                  <div className="absolute left-0 right-0 z-30 mt-1 max-h-72 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl divide-y divide-slate-100 dark:divide-slate-800">
                    {dbSearching && dbResults.length === 0 ? (
                      <div className="px-4 py-6 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin" /> Searching database...
                      </div>
                    ) : dbResults.length === 0 ? (
                      <div className="px-4 py-6 text-center text-xs text-slate-500">
                        No matching content found in Movies, Series, Animes or Live TV.
                      </div>
                    ) : (
                      dbResults.map((entry) => {
                        const title = entry.title || entry.name || 'Untitled';
                        const year = entry.release_date || entry.first_air_date || '';
                        return (
                          <button
                            key={`${entry.type}-${entry.id}`}
                            type="button"
                            onClick={() => handleSelectDbItem(entry)}
                            className="w-full px-3.5 py-2.5 text-left flex items-center gap-3 hover:bg-indigo-500/10 transition-colors"
                          >
                            {entry.poster_path ? (
                              <img
                                src={resolveMediaImage(entry.poster_path)}
                                alt={title}
                                className="h-12 w-9 rounded object-cover bg-slate-800 shrink-0"
                              />
                            ) : (
                              <div className="h-12 w-9 rounded bg-slate-200 dark:bg-slate-800 flex items-center justify-center text-slate-400 shrink-0">
                                <Film className="h-4 w-4" />
                              </div>
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-sm text-slate-900 dark:text-white truncate">
                                  {title}
                                </span>
                                <span
                                  className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${typeBadgeClass(
                                    entry.type
                                  )}`}
                                >
                                  {entry.type}
                                </span>
                                {Number(entry.premuim ?? entry.vip) === 1 && (
                                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-500">
                                    VIP
                                  </span>
                                )}
                                {Number(entry.active) === 0 && (
                                  <span className="rounded bg-slate-500/15 px-1.5 py-0.5 text-[10px] text-slate-400">
                                    Inactive
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-slate-500 truncate mt-0.5">
                                {[
                                  `ID #${entry.id}`,
                                  entry.genre || '',
                                  year,
                                  entry.quality || '',
                                  entry.vote_average ? `★ ${entry.vote_average}` : '',
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </p>
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Featured Custom Link *
                </label>
                <input
                  type="url"
                  placeholder="https://example.com/promo"
                  value={form.custom_link || ''}
                  onChange={(e) => setForm({ ...form, custom_link: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                />
              </div>
            )}
          </div>

          {/* Position, Media ID & Type */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Position (1-20) *
              </label>
              <select
                required
                value={form.position || ''}
                onChange={(e) => setForm({ ...form, position: Number(e.target.value) })}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
              >
                <option value="">Select Position</option>
                {positionOptions.map(({ pos, occupiedBy }) => (
                  <option key={pos} value={pos}>
                    Position {pos}
                    {occupiedBy ? ` (In use: ${occupiedBy.slice(0, 24)})` : ''}
                  </option>
                ))}
              </select>
            </div>

            {!Number(form.custom) && (
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Media ID (DB)
                </label>
                <input
                  type="number"
                  placeholder="Auto-filled from search"
                  value={form.featured_id ?? ''}
                  onChange={(e) => setForm({ ...form, featured_id: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Type *
              </label>
              <select
                value={normalizeFeaturedType(form.type)}
                onChange={(e) => setForm({ ...form, type: e.target.value })}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
              >
                {TYPE_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt === 'Serie' ? 'Serie' : opt === 'Streaming' ? 'Streaming (Live TV)' : opt}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Title & Overview */}
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Title *
              </label>
              <input
                type="text"
                required
                placeholder="Featured title *"
                value={form.title || ''}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Details / Overview
              </label>
              <textarea
                rows={3}
                placeholder="Synopsis or description..."
                value={form.overview || ''}
                onChange={(e) => setForm({ ...form, overview: e.target.value })}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>
          </div>

          {/* Metadata fields (populated automatically from DB) */}
          {!Number(form.custom) && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Genre
                </label>
                <input
                  type="text"
                  placeholder="Action, Drama..."
                  value={form.genre || ''}
                  onChange={(e) => setForm({ ...form, genre: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Release Date
                </label>
                <input
                  type="text"
                  placeholder="YYYY-MM-DD"
                  value={form.release_date || ''}
                  onChange={(e) => setForm({ ...form, release_date: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Vote Average
                </label>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max="10"
                  placeholder="8.5"
                  value={form.vote_average ?? ''}
                  onChange={(e) => setForm({ ...form, vote_average: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Quality
                </label>
                <input
                  type="text"
                  placeholder="4K, HD, Directo..."
                  value={form.quality || ''}
                  onChange={(e) => setForm({ ...form, quality: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
                />
              </div>
            </div>
          )}

          {/* Artwork */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <ImageInput
              label="Poster Path *"
              value={form.poster_path || ''}
              onChange={(url) => setForm({ ...form, poster_path: url })}
              uploadEndpoint="/admin/featured/image/store"
            />
            <ImageInput
              label="Backdrop Path"
              value={form.backdrop_path || ''}
              onChange={(url) =>
                setForm((prev) => ({
                  ...prev,
                  backdrop_path: url,
                  backdrop_path_tv: prev.backdrop_path_tv ? prev.backdrop_path_tv : url,
                }))
              }
              uploadEndpoint="/admin/featured/image/store"
              aspect="backdrop"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <ImageInput
              label="TV Backdrop Path"
              value={form.backdrop_path_tv || ''}
              onChange={(url) => setForm({ ...form, backdrop_path_tv: url })}
              uploadEndpoint="/admin/featured/image/store"
              aspect="backdrop"
            />
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Background Video URL
              </label>
              <input
                type="text"
                placeholder="https://... (optional trailer / preview video)"
                value={form.backgroundvideo || ''}
                onChange={(e) => setForm({ ...form, backgroundvideo: e.target.value })}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>
          </div>

          {/* MiniPoster & Flags */}
          {!Number(form.custom) && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-3">
              <div className="flex flex-wrap gap-5 text-xs">
                <label className="inline-flex items-center gap-1.5 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(Number(form.premuim))}
                    onChange={(e) => setForm({ ...form, premuim: e.target.checked ? 1 : 0 })}
                  />
                  Premium Content (VIP Only)
                </label>
                <label className="inline-flex items-center gap-1.5 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(Number(form.enable_miniposter))}
                    onChange={(e) => setForm({ ...form, enable_miniposter: e.target.checked ? 1 : 0 })}
                  />
                  Enable MiniPoster
                </label>
              </div>

              {Boolean(Number(form.enable_miniposter)) && (
                <ImageInput
                  label="MiniPoster (PNG)"
                  value={form.miniposter || ''}
                  onChange={(url) => setForm({ ...form, miniposter: url })}
                  uploadEndpoint="/admin/featured/image/store"
                  aspect="square"
                />
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-5 py-2 text-sm font-semibold text-white"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {form.id ? 'Save Changes' : 'Add to Featured'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
