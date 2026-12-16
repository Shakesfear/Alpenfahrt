import React, { useState } from 'react';
import {
  computeEffectiveLthr,
  computeEffectiveMaxHr,
  computeHrZones,
  computePowerZones,
  DEFAULT_RIDER_PROFILE,
  estimateVo2Max,
  getCogganCategory,
  riderProfileToPhysicsConfig,
  sanitizeRiderProfile,
  type AthleteSex,
  type RiderProfile,
} from '../store/riderProfile.js';

interface RiderProfileModalProps {
  profile: RiderProfile;
  suggestedEftpW?: number | null;
  onSave: (profile: RiderProfile) => void;
  onClose: () => void;
}

export const RiderProfileModal: React.FC<RiderProfileModalProps> = ({
  profile,
  suggestedEftpW = null,
  onSave,
  onClose,
}) => {
  const [weightKg, setWeightKg] = useState(profile.weightKg);
  const [heightCm, setHeightCm] = useState(profile.heightCm);
  const [bikeWeightKg, setBikeWeightKg] = useState(profile.bikeWeightKg);
  const [ftpW, setFtpW] = useState(profile.ftpW);
  const [age, setAge] = useState(profile.age);
  const [sex, setSex] = useState<AthleteSex>(profile.sex);
  const [restingHrBpm, setRestingHrBpm] = useState(profile.restingHrBpm);
  const [maxHrOverride, setMaxHrOverride] = useState<string>(
    profile.maxHrBpm !== null ? String(profile.maxHrBpm) : '',
  );
  const [lthrOverride, setLthrOverride] = useState<string>(
    profile.lthrBpm !== null ? String(profile.lthrBpm) : '',
  );

  const preview = sanitizeRiderProfile({
    weightKg,
    heightCm,
    bikeWeightKg,
    ftpW,
    age,
    sex,
    restingHrBpm,
    maxHrBpm: maxHrOverride.trim() === '' ? null : Number(maxHrOverride),
    lthrBpm: lthrOverride.trim() === '' ? null : Number(lthrOverride),
  });

  const phys = riderProfileToPhysicsConfig(preview);
  const totalMassKg = preview.weightKg + preview.bikeWeightKg;
  const ftpWkg = preview.ftpW / preview.weightKg;
  const effMaxHr = computeEffectiveMaxHr(preview);
  const effLthr = computeEffectiveLthr(preview);
  const vo2Max = estimateVo2Max(preview);
  const cogganCat = getCogganCategory(ftpWkg, preview.sex);
  const powerZones = computePowerZones(preview.ftpW);
  const hrZones = computeHrZones(preview);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(preview);
    onClose();
  };

  return (
    <div
      className="modal-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Rider Physiology and Physics Configuration"
    >
      <div
        className="modal-card modal-card-wide glass-panel"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <div className="modal-title">Athlete Physiology, FTP &amp; Physics Config</div>
            <div className="modal-sub">
              Synced locally &amp; to server · drives ERG targets, power/HR zones, physics CdA &amp; scientific training plans
            </div>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Close rider config">
            ×
          </button>
        </div>

        <form className="modal-form" onSubmit={handleSubmit}>
          <div className="config-grid config-grid-3">
            <label className="config-field">
              <span className="config-label">Weight (kg)</span>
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
              <span className="config-label">Height / Size (cm)</span>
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
              <span className="config-label">Estimated FTP (W)</span>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  type="number"
                  min={80}
                  max={550}
                  step={1}
                  value={ftpW}
                  onChange={(e) => setFtpW(Number(e.target.value))}
                  className="config-input"
                  style={{ flex: 1 }}
                />
                {suggestedEftpW && Math.abs(suggestedEftpW - ftpW) >= 3 && (
                  <button
                    type="button"
                    className="btn-secondary"
                    style={{ fontSize: 10, padding: '6px 8px', whiteSpace: 'nowrap' }}
                    onClick={() => setFtpW(Math.round(suggestedEftpW))}
                    title="Apply eFTP estimated from your last 6 months of rides"
                  >
                    Use {Math.round(suggestedEftpW)} W
                  </button>
                )}
              </div>
              <input
                type="range"
                min={100}
                max={450}
                step={5}
                value={Math.min(450, Math.max(100, ftpW))}
                onChange={(e) => setFtpW(Number(e.target.value))}
              />
            </label>

            <label className="config-field">
              <span className="config-label">Age (years)</span>
              <input
                type="number"
                min={14}
                max={90}
                step={1}
                value={age}
                onChange={(e) => setAge(Number(e.target.value))}
                className="config-input"
              />
              <span className="config-hint">
                {preview.age >= 45 ? 'Masters 2:1 recovery mesocycle' : 'Standard 3:1 load mesocycle'}
              </span>
            </label>

            <label className="config-field">
              <span className="config-label">Sex (TRIMP / W/kg)</span>
              <select
                className="config-input"
                value={sex}
                onChange={(e) => setSex(e.target.value as AthleteSex)}
              >
                <option value="male">Male</option>
                <option value="female">Female</option>
                <option value="other">Other / Neutral</option>
              </select>
              <span className="config-hint">Calibrates Banister TRIMP &amp; benchmarks</span>
            </label>

            <label className="config-field">
              <span className="config-label">Bike + Gear (kg)</span>
              <input
                type="number"
                min={5.5}
                max={22}
                step={0.1}
                value={bikeWeightKg}
                onChange={(e) => setBikeWeightKg(Number(e.target.value))}
                className="config-input"
              />
              <span className="config-hint">System mass: {totalMassKg.toFixed(1)} kg</span>
            </label>

            <label className="config-field">
              <span className="config-label">Resting HR (bpm)</span>
              <input
                type="number"
                min={34}
                max={100}
                step={1}
                value={restingHrBpm}
                onChange={(e) => setRestingHrBpm(Number(e.target.value))}
                className="config-input"
              />
            </label>

            <label className="config-field">
              <span className="config-label">Max HR (bpm · Auto {Math.round(208 - 0.7 * preview.age)})</span>
              <input
                type="number"
                min={120}
                max={225}
                step={1}
                placeholder={`Auto (${Math.round(208 - 0.7 * preview.age)})`}
                value={maxHrOverride}
                onChange={(e) => setMaxHrOverride(e.target.value)}
                className="config-input"
              />
            </label>

            <label className="config-field">
              <span className="config-label">LTHR (bpm · Auto {Math.round(effMaxHr * 0.88)})</span>
              <input
                type="number"
                min={100}
                max={215}
                step={1}
                placeholder={`Auto (${Math.round(effMaxHr * 0.88)})`}
                value={lthrOverride}
                onChange={(e) => setLthrOverride(e.target.value)}
                className="config-input"
              />
            </label>
          </div>

          <div className="config-preview config-preview-4">
            <div className="config-preview-item">
              <span className="config-preview-label">FTP W/kg &amp; Tier</span>
              <strong>
                {ftpWkg.toFixed(2)} W/kg · {cogganCat}
              </strong>
            </div>
            <div className="config-preview-item">
              <span className="config-preview-label">Est. VO₂max</span>
              <strong>{vo2Max.toFixed(1)} ml/kg/min</strong>
            </div>
            <div className="config-preview-item">
              <span className="config-preview-label">CdA (Hoods / Drops)</span>
              <strong>
                {(phys.cdaHoods ?? 0.32).toFixed(3)} / {(phys.cdaDrops ?? 0.275).toFixed(3)} m²
              </strong>
            </div>
            <div className="config-preview-item">
              <span className="config-preview-label">HR Anchors (Rest / LTHR / Max)</span>
              <strong>
                {preview.restingHrBpm} / {effLthr} / {effMaxHr} bpm
              </strong>
            </div>
          </div>

          {/* Live Coggan Power Zones & Friel HR Zones Reference */}
          <div className="zones-preview-split">
            <div className="zone-table-card">
              <div className="zone-table-title">Coggan Power Zones (FTP {preview.ftpW} W)</div>
              <div className="zone-pill-list">
                {powerZones.map((z) => (
                  <div key={z.zone} className="zone-pill-row">
                    <span className="zone-dot" style={{ background: z.color }} />
                    <span className="zone-name">
                      {z.shortName} {z.name}
                    </span>
                    <span className="zone-range">
                      {z.maxW !== null ? `${z.minW}–${z.maxW} W` : `>${z.minW} W`}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="zone-table-card">
              <div className="zone-table-title">Heart Rate Zones (LTHR {effLthr} bpm)</div>
              <div className="zone-pill-list">
                {hrZones.map((z) => (
                  <div key={z.zone} className="zone-pill-row">
                    <span className="zone-dot" style={{ background: z.color }} />
                    <span className="zone-name">
                      Z{z.zone} {z.name}
                    </span>
                    <span className="zone-range">
                      {z.minBpm}–{z.maxBpm} bpm
                    </span>
                  </div>
                ))}
              </div>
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
                setAge(DEFAULT_RIDER_PROFILE.age);
                setSex(DEFAULT_RIDER_PROFILE.sex);
                setRestingHrBpm(DEFAULT_RIDER_PROFILE.restingHrBpm);
                setMaxHrOverride('');
                setLthrOverride('');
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
