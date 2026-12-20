import React, { useState } from 'react';

export interface FinishedRideSummary {
  id: string;
  routeName: string;
  workoutName?: string | null;
  durationSec: number;
  totalDistanceM: number;
  totalAscentM: number;
  avgPowerW: number;
  normalizedPowerW?: number | null;
  tss?: number | null;
  maxPowerW?: number | undefined;
  avgSpeedKmh: number;
  avgHeartRateBpm: number | null;
  fitExportTriggered: boolean;
  serverFitFile?: string | null;
  derivedTestFtpW?: number | null;
  stravaConnected?: boolean;
  autoUploadQueued?: boolean;
}

interface ExerciseSummaryModalProps {
  summary: FinishedRideSummary;
  riderWeightKg: number;
  currentFtpW: number;
  onApplyEstimatedFtp?: (ftpW: number) => void;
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
  currentFtpW,
  onApplyEstimatedFtp,
  onClose,
  onStartNew,
}) => {
  const [stravaUploading, setStravaUploading] = useState(false);
  const [stravaMsg, setStravaMsg] = useState<string | null>(
    summary.autoUploadQueued ? 'Auto-uploading .FIT to Strava in background…' : null,
  );
  const [stravaUrl, setStravaUrl] = useState<string | null>(null);
  const [ftpApplied, setFtpApplied] = useState(false);

  const fitUrl = `/api/rides/${encodeURIComponent(summary.id)}/export.fit`;
  const gpxUrl = `/api/rides/${encodeURIComponent(summary.id)}/export.gpx`;
  const avgWkg = summary.avgPowerW / Math.max(35, riderWeightKg);

  const handleUploadStrava = async () => {
    setStravaUploading(true);
    setStravaMsg(null);
    try {
      const resp = await fetch(`/api/strava/upload/${encodeURIComponent(summary.id)}`, {
        method: 'POST',
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        stravaUrl?: string | null;
        message?: string;
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        setStravaMsg(data.error ?? 'Strava upload failed.');
      } else {
        setStravaMsg(data.message ?? 'Uploaded to Strava!');
        if (data.stravaUrl) setStravaUrl(data.stravaUrl);
      }
    } catch (err) {
      setStravaMsg(err instanceof Error ? err.message : 'Strava upload failed.');
    } finally {
      setStravaUploading(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Exercise Finished Summary">
      <div className="modal-card glass-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <div className="modal-title">
              Exercise Finished — {summary.workoutName ? `${summary.workoutName} · ${summary.routeName}` : summary.routeName}
            </div>
            <div className="modal-sub">
              {summary.serverFitFile
                ? `Saved .FIT automatically to server Downloads (${summary.serverFitFile}).`
                : summary.fitExportTriggered
                  ? 'Binary Garmin / Strava .FIT file exported automatically.'
                  : 'Ride saved to 6-month training history — download .FIT/.GPX or push to Strava below.'}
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
            <span className="summary-label">AVG / NP POWER</span>
            <strong className="summary-val">
              {Math.round(summary.avgPowerW)} W
              {summary.normalizedPowerW ? ` · NP ${Math.round(summary.normalizedPowerW)} W` : ` (${avgWkg.toFixed(2)} W/kg)`}
            </strong>
          </div>
          <div className="summary-stat">
            <span className="summary-label">TRAINING LOAD (TSS)</span>
            <strong className="summary-val">
              {summary.tss != null ? `${Math.round(summary.tss)} TSS` : `${summary.avgSpeedKmh.toFixed(1)} km/h`}
            </strong>
          </div>
          <div className="summary-stat">
            <span className="summary-label">AVG HR / SPEED</span>
            <strong className="summary-val">
              {summary.avgHeartRateBpm ? `${Math.round(summary.avgHeartRateBpm)} bpm` : '--'} · {summary.avgSpeedKmh.toFixed(1)} km/h
            </strong>
          </div>
        </div>

        {summary.derivedTestFtpW && summary.derivedTestFtpW >= 100 && (
          <div className="summary-callout">
            <div>
              <strong>New Estimated FTP Detected: {summary.derivedTestFtpW} W</strong>
              <span className="summary-callout-sub">
                (Current profile FTP: {currentFtpW} W · Δ {summary.derivedTestFtpW - currentFtpW >= 0 ? '+' : ''}
                {summary.derivedTestFtpW - currentFtpW} W)
              </span>
            </div>
            {onApplyEstimatedFtp && !ftpApplied ? (
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  onApplyEstimatedFtp(summary.derivedTestFtpW!);
                  setFtpApplied(true);
                }}
              >
                Update Profile FTP
              </button>
            ) : (
              <span style={{ color: '#4ade80', fontWeight: 700, fontSize: 12 }}>FTP Updated ✓</span>
            )}
          </div>
        )}

        {stravaMsg && (
          <div className="summary-strava-status">
            <span>{stravaMsg}</span>
            {stravaUrl && (
              <a href={stravaUrl} target="_blank" rel="noreferrer" className="strava-ext-link">
                View on Strava ↗
              </a>
            )}
          </div>
        )}

        <div className="modal-actions">
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <a className="btn-primary" href={fitUrl} download style={{ textDecoration: 'none' }}>
              Download .FIT
            </a>
            <a className="btn-secondary" href={gpxUrl} download style={{ textDecoration: 'none' }}>
              Download .GPX
            </a>
            {summary.stravaConnected && !stravaUrl && (
              <button
                type="button"
                className="btn-strava"
                disabled={stravaUploading}
                onClick={() => void handleUploadStrava()}
              >
                {stravaUploading ? 'Uploading…' : 'Upload to Strava'}
              </button>
            )}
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
