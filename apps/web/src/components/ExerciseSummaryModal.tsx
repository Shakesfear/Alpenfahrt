import React from 'react';

export interface FinishedRideSummary {
  id: string;
  routeName: string;
  durationSec: number;
  totalDistanceM: number;
  totalAscentM: number;
  avgPowerW: number;
  maxPowerW?: number | undefined;
  avgSpeedKmh: number;
  avgHeartRateBpm: number | null;
  fitExportTriggered: boolean;
}

interface ExerciseSummaryModalProps {
  summary: FinishedRideSummary;
  riderWeightKg: number;
  onClose: () => void;
  onStartNew: () => void;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export const ExerciseSummaryModal: React.FC<ExerciseSummaryModalProps> = ({
  summary,
  riderWeightKg,
  onClose,
  onStartNew,
}) => {
  const fitUrl = `/api/rides/${encodeURIComponent(summary.id)}/export.fit`;
  const gpxUrl = `/api/rides/${encodeURIComponent(summary.id)}/export.gpx`;
  const avgWkg = summary.avgPowerW / Math.max(35, riderWeightKg);

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Exercise Finished Summary">
      <div className="modal-card glass-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <div className="modal-title">Exercise Finished — {summary.routeName}</div>
            <div className="modal-sub">
              {summary.fitExportTriggered
                ? 'Binary Garmin / Strava .FIT file exported automatically.'
                : 'Ride saved — download your .FIT or .GPX file below.'}
            </div>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Close summary">
            ×
          </button>
        </div>

        <div className="summary-grid">
          <div className="summary-stat">
            <span className="summary-label">DURATION</span>
            <strong className="summary-val">{formatDuration(summary.durationSec)}</strong>
          </div>
          <div className="summary-stat">
            <span className="summary-label">DISTANCE</span>
            <strong className="summary-val">{(summary.totalDistanceM / 1000).toFixed(2)} km</strong>
          </div>
          <div className="summary-stat">
            <span className="summary-label">ASCENT</span>
            <strong className="summary-val">+{Math.round(summary.totalAscentM)} m</strong>
          </div>
          <div className="summary-stat">
            <span className="summary-label">AVG POWER</span>
            <strong className="summary-val">
              {Math.round(summary.avgPowerW)} W ({avgWkg.toFixed(2)} W/kg)
            </strong>
          </div>
          <div className="summary-stat">
            <span className="summary-label">AVG SPEED</span>
            <strong className="summary-val">{summary.avgSpeedKmh.toFixed(1)} km/h</strong>
          </div>
          <div className="summary-stat">
            <span className="summary-label">AVG HR</span>
            <strong className="summary-val">
              {summary.avgHeartRateBpm ? `${Math.round(summary.avgHeartRateBpm)} bpm` : '--'}
            </strong>
          </div>
        </div>

        <div className="modal-actions">
          <div style={{ display: 'flex', gap: 8 }}>
            <a className="btn-primary" href={fitUrl} download style={{ textDecoration: 'none' }}>
              Download .FIT
            </a>
            <a className="btn-secondary" href={gpxUrl} download style={{ textDecoration: 'none' }}>
              Download .GPX
            </a>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn-secondary" onClick={onStartNew}>
              New Ride
            </button>
            <button type="button" className="btn-secondary" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
