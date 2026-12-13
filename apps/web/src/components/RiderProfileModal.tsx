import React, { useState } from 'react';
import {
  DEFAULT_RIDER_PROFILE,
  riderProfileToPhysicsConfig,
  sanitizeRiderProfile,
  type RiderProfile,
} from '../store/riderProfile.js';

interface RiderProfileModalProps {
  profile: RiderProfile;
  onSave: (profile: RiderProfile) => void;
  onClose: () => void;
}

export const RiderProfileModal: React.FC<RiderProfileModalProps> = ({
  profile,
  onSave,
  onClose,
}) => {
  const [weightKg, setWeightKg] = useState(profile.weightKg);
  const [heightCm, setHeightCm] = useState(profile.heightCm);
  const [bikeWeightKg, setBikeWeightKg] = useState(profile.bikeWeightKg);
  const [ftpW, setFtpW] = useState(profile.ftpW);

  const preview = sanitizeRiderProfile({ weightKg, heightCm, bikeWeightKg, ftpW });
  const phys = riderProfileToPhysicsConfig(preview);
  const totalMassKg = preview.weightKg + preview.bikeWeightKg;
  const ftpWkg = preview.ftpW / preview.weightKg;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(preview);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Rider Weight and Size Configuration">
      <div className="modal-card glass-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <div className="modal-title">Rider Profile &amp; Physics Config</div>
            <div className="modal-sub">
              Saved locally · calibrates climbing gravity, aerodynamic CdA &amp; W/kg
            </div>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Close rider config">
            ×
          </button>
        </div>

        <form className="modal-form" onSubmit={handleSubmit}>
          <div className="config-grid">
            <label className="config-field">
              <span className="config-label">Rider Weight (kg)</span>
              <input
                type="number"
                min={35}
                max={160}
                step={0.5}
                value={weightKg}
                onChange={(e) => setWeightKg(Number(e.target.value))}
                className="config-input"
              />
              <input
                type="range"
                min={40}
                max={130}
                step={0.5}
                value={Math.min(130, Math.max(40, weightKg))}
                onChange={(e) => setWeightKg(Number(e.target.value))}
              />
            </label>

            <label className="config-field">
              <span className="config-label">Rider Height / Size (cm)</span>
              <input
                type="number"
                min={135}
                max={220}
                step={1}
                value={heightCm}
                onChange={(e) => setHeightCm(Number(e.target.value))}
                className="config-input"
              />
              <input
                type="range"
                min={145}
                max={210}
                step={1}
                value={Math.min(210, Math.max(145, heightCm))}
                onChange={(e) => setHeightCm(Number(e.target.value))}
              />
            </label>

            <label className="config-field">
              <span className="config-label">Bike + Gear Weight (kg)</span>
              <input
                type="number"
                min={5.5}
                max={22}
                step={0.1}
                value={bikeWeightKg}
                onChange={(e) => setBikeWeightKg(Number(e.target.value))}
                className="config-input"
              />
            </label>

            <label className="config-field">
              <span className="config-label">FTP (Watts)</span>
              <input
                type="number"
                min={80}
                max={550}
                step={5}
                value={ftpW}
                onChange={(e) => setFtpW(Number(e.target.value))}
                className="config-input"
              />
            </label>
          </div>

          <div className="config-preview">
            <div className="config-preview-item">
              <span className="config-preview-label">System Mass</span>
              <strong>{totalMassKg.toFixed(1)} kg</strong>
            </div>
            <div className="config-preview-item">
              <span className="config-preview-label">CdA (Hoods / Drops)</span>
              <strong>
                {(phys.cdaHoods ?? 0.32).toFixed(3)} / {(phys.cdaDrops ?? 0.275).toFixed(3)} m²
              </strong>
            </div>
            <div className="config-preview-item">
              <span className="config-preview-label">FTP W/kg</span>
              <strong>{ftpWkg.toFixed(2)} W/kg</strong>
            </div>
          </div>

          <div className="modal-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setWeightKg(DEFAULT_RIDER_PROFILE.weightKg);
                setHeightCm(DEFAULT_RIDER_PROFILE.heightCm);
                setBikeWeightKg(DEFAULT_RIDER_PROFILE.bikeWeightKg);
                setFtpW(DEFAULT_RIDER_PROFILE.ftpW);
              }}
            >
              Reset Defaults
            </button>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn-secondary" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn-primary">
                Save Profile
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
