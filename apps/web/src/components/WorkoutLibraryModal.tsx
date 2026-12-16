import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BUILTIN_WORKOUTS } from '../workout/builtInWorkouts.js';
import { parseZwoXml, type ParsedWorkout } from '../workout/zwoCodec.js';
import { renderWorkoutProfileSvg } from './WorkoutHudOverlay.js';

interface StoredWorkoutDto {
  id: string;
  name: string;
  author: string;
  description: string;
  category: string;
  tags: string[];
  durationSec: number;
  estimatedTss: number;
  intensityFactor: number;
  zwoXml: string;
  source: string;
}

interface WorkoutLibraryModalProps {
  ftpW: number;
  onStartWorkout: (workout: ParsedWorkout, enableErg: boolean) => void;
  onClose: () => void;
}

function formatMins(sec: number): string {
  return `${Math.round(sec / 60)} min`;
}

export const WorkoutLibraryModal: React.FC<WorkoutLibraryModalProps> = ({
  ftpW,
  onStartWorkout,
  onClose,
}) => {
  const builtIns = BUILTIN_WORKOUTS;
  const [customWorkouts, setCustomWorkouts] = useState<ParsedWorkout[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [searchText, setSearchText] = useState('');
  const [enableErgOnStart, setEnableErgOnStart] = useState(true);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadCustomWorkouts = async () => {
    try {
      const resp = await fetch('/api/workouts');
      if (!resp.ok) return;
      const data = (await resp.json()) as { workouts?: StoredWorkoutDto[] };
      const parsed: ParsedWorkout[] = [];
      for (const w of data.workouts ?? []) {
        try {
          parsed.push(parseZwoXml(w.zwoXml, w.id, w.category || 'Custom'));
        } catch {
          // Ignore malformed custom xml
        }
      }
      setCustomWorkouts(parsed);
    } catch {
      // Offline / API unavailable
    }
  };

  useEffect(() => {
    void loadCustomWorkouts();
  }, []);

  const allWorkouts = useMemo(
    () => [...customWorkouts.map((w) => ({ ...w, isCustom: true })), ...builtIns.map((w) => ({ ...w, isCustom: false }))],
    [customWorkouts, builtIns],
  );

  const categories = useMemo(() => {
    const set = new Set<string>(['All']);
    if (customWorkouts.length > 0) set.add('Custom');
    for (const w of builtIns) set.add(w.category);
    return Array.from(set);
  }, [builtIns, customWorkouts.length]);

  const filtered = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return allWorkouts.filter((w) => {
      if (selectedCategory === 'Custom' && !w.isCustom) return false;
      if (selectedCategory !== 'All' && selectedCategory !== 'Custom' && w.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        w.name.toLowerCase().includes(q) ||
        w.description.toLowerCase().includes(q) ||
        w.category.toLowerCase().includes(q) ||
        w.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [allWorkouts, selectedCategory, searchText]);

  const handleZwoImportFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setImporting(true);
    setStatusMsg(null);
    let added = 0;
    const errors: string[] = [];

    for (const file of Array.from(files)) {
      try {
        const xml = await file.text();
        const parsed = parseZwoXml(xml, undefined, 'Custom');
        const resp = await fetch('/api/workouts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: parsed.id,
            name: parsed.name,
            author: parsed.author,
            description: parsed.description,
            category: 'Custom',
            tags: parsed.tags,
            durationSec: parsed.totalDurationSec,
            estimatedTss: parsed.estimatedTss,
            intensityFactor: parsed.intensityFactor,
            zwoXml: parsed.zwoXml,
            source: 'custom',
          }),
        });
        if (!resp.ok) throw new Error(`Save failed (${resp.status})`);
        added++;
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : 'Invalid .zwo XML'}`);
      }
    }

    await loadCustomWorkouts();
    setImporting(false);
    if (errors.length > 0) {
      setStatusMsg(`Imported ${added} workout(s). Errors: ${errors.join('; ')}`);
    } else {
      setStatusMsg(`Imported ${added} Zwift .zwo workout(s) into your library!`);
      setSelectedCategory('All');
    }
  };

  const handleDeleteCustom = async (id: string) => {
    try {
      await fetch(`/api/workouts/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setCustomWorkouts((prev) => prev.filter((w) => w.id !== id));
    } catch {
      // ignore
    }
  };

  const handleDownloadZwo = (w: ParsedWorkout) => {
    const blob = new Blob([w.zwoXml], { type: 'application/xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${w.name.replace(/[^a-zA-Z0-9_-]+/g, '_')}.zwo`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Zwift Workouts Library">
      <div className="modal-card modal-card-wide glass-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <div className="modal-title">Structured Workouts (Zwift .zwo Format)</div>
            <div className="modal-sub">
              Scaled automatically to your FTP ({ftpW} W) · Supports Warmup, Cooldown, Ramp, SteadyState, IntervalsT, FreeRide &amp; coaching cues.
            </div>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Close workouts library">
            ×
          </button>
        </div>

        {/* Toolbar: Import .zwo + Search + ERG Default Toggle */}
        <div className="wklib-toolbar">
          <div className="wklib-toolbar-left">
            <input
              ref={fileInputRef}
              type="file"
              accept=".zwo,.xml"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                void handleZwoImportFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="btn-primary"
              disabled={importing}
              onClick={() => fileInputRef.current?.click()}
            >
              {importing ? 'Importing…' : '+ Import Zwift .zwo'}
            </button>
            <input
              type="search"
              className="wklib-search"
              placeholder="Filter workouts…"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
            />
          </div>

          <label className="wklib-erg-toggle">
            <input
              type="checkbox"
              checked={enableErgOnStart}
              onChange={(e) => setEnableErgOnStart(e.target.checked)}
            />
            <span>Auto-engage ERG Mode on start</span>
          </label>
        </div>

        {/* Category filter chips */}
        <div className="wklib-cats">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              className={`wklib-cat-chip ${selectedCategory === cat ? 'is-active' : ''}`}
              onClick={() => setSelectedCategory(cat)}
            >
              {cat}
            </button>
          ))}
        </div>

        {statusMsg && <div className="wklib-status">{statusMsg}</div>}

        {/* Workout Cards Grid */}
        <div className="wklib-grid">
          {filtered.map((w) => (
            <div key={w.id} className="wklib-card">
              <div className="wklib-card-head">
                <div>
                  <span className="wklib-card-cat">{w.isCustom ? 'Custom .zwo' : w.category}</span>
                  <div className="wklib-card-title">{w.name}</div>
                </div>
                <div className="wklib-card-stats">
                  <span>{formatMins(w.totalDurationSec)}</span>
                  <span>{Math.round(w.estimatedTss)} TSS</span>
                  <span>IF {w.intensityFactor.toFixed(2)}</span>
                </div>
              </div>

              <div className="wklib-card-svg">
                {renderWorkoutProfileSvg(w.steps, w.totalDurationSec, { width: 320, height: 48 })}
              </div>

              <p className="wklib-card-desc">{w.description || `${w.steps.length} structured intervals`}</p>

              <div className="wklib-card-actions">
                <button
                  type="button"
                  className="btn-primary wklib-ride-btn"
                  onClick={() => {
                    onStartWorkout(w, enableErgOnStart);
                    onClose();
                  }}
                >
                  ▶ Ride Workout {enableErgOnStart ? '(ERG)' : '(SIM)'}
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => handleDownloadZwo(w)}
                  title="Export standard Zwift .zwo file"
                >
                  .zwo
                </button>
                {w.isCustom && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => void handleDeleteCustom(w.id)}
                    title="Delete custom workout"
                  >
                    ✕
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
