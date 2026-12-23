import React, { useState } from 'react';
import {
  computeEffectiveLthr,
  computeEffectiveMaxHr,
  computeHrZones,
  computePowerZones,
  DEFAULT_RIDER_APPEARANCE,
  DEFAULT_RIDER_PROFILE,
  estimateVo2Max,
  getCogganCategory,
  riderProfileToPhysicsConfig,
  sanitizeRiderAppearance,
  sanitizeRiderProfile,
  SWISS_KIT_PRESETS,
  type AthleteSex,
  type BikeArchetypeId,
  type EyewearTintId,
  type HairStyleId,
  type RiderAppearance,
  type RiderProfile,
  type TireSidewallId,
  type WeatherKitMode,
  type WheelDepthId,
} from '../store/riderProfile.js';

interface RiderProfileModalProps {
  profile: RiderProfile;
  suggestedEftpW?: number | null;
  onSave: (profile: RiderProfile) => void;
  onTriggerAction?: (action: 'drink' | 'celebrate') => void;
  onClose: () => void;
}

const SKIN_TONES = [
  { label: 'Porcelain', hex: '#f0cbb4' },
  { label: 'Fair',      hex: '#e4b79b' },
  { label: 'Alpine Tan', hex: '#d6a488' },
  { label: 'Olive',     hex: '#bd8867' },
  { label: 'Bronze',    hex: '#926043' },
  { label: 'Deep',      hex: '#5c3a27' },
];

const HAIR_COLORS = [
  { label: 'Jet Black', hex: '#1a1818' },
  { label: 'Espresso',  hex: '#3b281c' },
  { label: 'Chestnut',  hex: '#6e4528' },
  { label: 'Blonde',    hex: '#c49b5a' },
  { label: 'Silver',    hex: '#aeb4be' },
];

const HELMET_COLORS = [
  { label: 'Alpine White', hex: '#f0f2f5' },
  { label: 'Matte Carbon', hex: '#1f242d' },
  { label: 'Swiss Red',    hex: '#d6141a' },
  { label: 'High-Vis',     hex: '#a3e635' },
  { label: 'Glacier Blue', hex: '#1d6ce0' },
];

const BIKE_PAINTS = [
  { label: 'Swiss Red',    hex: '#d6141a' },
  { label: 'Raw Carbon',   hex: '#1c2028' },
  { label: 'Pearl White',  hex: '#ebedf2' },
  { label: 'Glacier Blue', hex: '#1663cf' },
  { label: 'Alpine Pine',  hex: '#0e7445' },
  { label: 'Tour Gold',    hex: '#e6b115' },
];

const BIKE_ARCHETYPES: Array<{ id: BikeArchetypeId; title: string; subtitle: string }> = [
  { id: 'aero_road',      title: 'Aero Road',      subtitle: '55mm carbon rims · Kamm aero frame' },
  { id: 'alpine_climber', title: 'Alpine Climber', subtitle: '30mm climbing rims · ultralight tubes' },
  { id: 'swiss_gravel',   title: 'Swiss Gravel',   subtitle: '38c tan-wall tires · flared bars & bag' },
  { id: 'time_trial',     title: 'TT / Aero',      subtitle: 'Rear carbon disc · clip-on aero bars' },
];

export const RiderProfileModal: React.FC<RiderProfileModalProps> = ({
  profile,
  suggestedEftpW = null,
  onSave,
  onTriggerAction,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<'physiology' | 'studio'>('physiology');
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
  const [appearance, setAppearance] = useState<RiderAppearance>(() =>
    sanitizeRiderAppearance(profile.appearance),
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
    appearance,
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
      aria-label="Rider Physiology and Swiss Rider Studio Configuration"
    >
      <div
        className="modal-card modal-card-wide glass-panel"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <div className="modal-title">Athlete Physiology &amp; Swiss Rider Studio</div>
            <div className="modal-sub">
              Live-synced to UE 5.9 RTX &amp; physics · drives skeletal morphs, kits, bike archetypes, power/HR zones &amp; training plans
            </div>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Close rider config">
            ×
          </button>
        </div>

        {/* Clean 2-Tab Switcher: Physiology & Zones vs Swiss Rider Studio & Bike Garage */}
        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          <button
            type="button"
            className={activeTab === 'physiology' ? 'btn-primary' : 'btn-secondary'}
            style={{ flex: 1, padding: '8px 12px', fontSize: 12 }}
            onClick={() => setActiveTab('physiology')}
          >
            Physiology, FTP &amp; Zones
          </button>
          <button
            type="button"
            className={activeTab === 'studio' ? 'btn-primary' : 'btn-secondary'}
            style={{ flex: 1, padding: '8px 12px', fontSize: 12 }}
            onClick={() => setActiveTab('studio')}
          >
            Swiss Rider Studio &amp; Bike Garage
          </button>
        </div>

        <form className="modal-form" onSubmit={handleSubmit}>
          {activeTab === 'physiology' ? (
            <>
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
                  <span className="config-label">Sex (Morph / TRIMP / W/kg)</span>
                  <select
                    className="config-input"
                    value={sex}
                    onChange={(e) => setSex(e.target.value as AthleteSex)}
                  >
                    <option value="male">Male</option>
                    <option value="female">Female</option>
                    <option value="other">Other / Neutral</option>
                  </select>
                  <span className="config-hint">Drives 3D skeletal silhouette &amp; benchmarks</span>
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
            </>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* 10 Swiss National, Cantonal & Retro Cycling Kits + Custom 2-Tone Club Picker */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <span className="config-label">Swiss National &amp; Cantonal Kit Library (10 Kits + Custom)</span>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 11 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                      <span>Jersey</span>
                      <input
                        type="color"
                        value={appearance.jerseyHex}
                        onChange={(e) => setAppearance((prev) => ({ ...prev, jerseyHex: e.target.value }))}
                        style={{ width: 22, height: 18, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
                      />
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                      <span>Accent</span>
                      <input
                        type="color"
                        value={appearance.accentHex}
                        onChange={(e) => setAppearance((prev) => ({ ...prev, accentHex: e.target.value }))}
                        style={{ width: 22, height: 18, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
                      />
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={appearance.showSwissCross}
                        onChange={(e) => setAppearance((prev) => ({ ...prev, showSwissCross: e.target.checked }))}
                      />
                      <span>Swiss Cross</span>
                    </label>
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6 }}>
                  {SWISS_KIT_PRESETS.map((kit) => {
                    const selected = appearance.kitPreset === kit.id;
                    return (
                      <button
                        key={kit.id}
                        type="button"
                        className={selected ? 'btn-primary' : 'btn-secondary'}
                        style={{
                          padding: '7px 8px',
                          fontSize: 11,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          justifyContent: 'flex-start',
                          border: selected ? '1px solid #38bdf8' : undefined,
                        }}
                        onClick={() =>
                          setAppearance((prev) => ({
                            ...prev,
                            kitPreset: kit.id,
                            jerseyHex: kit.jerseyHex,
                            accentHex: kit.accentHex,
                            showSwissCross: kit.showSwissCross,
                          }))
                        }
                      >
                        <span
                          style={{
                            width: 14,
                            height: 14,
                            borderRadius: 4,
                            background: kit.jerseyHex,
                            border: `2px solid ${kit.accentHex}`,
                            flexShrink: 0,
                          }}
                        />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {kit.name}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 4 Swiss Bike Archetypes */}
              <div>
                <div className="config-label" style={{ marginBottom: 6 }}>
                  Swiss Bike Garage (Archetype &amp; Geometry)
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                  {BIKE_ARCHETYPES.map((bk) => {
                    const selected = appearance.bikeArchetype === bk.id;
                    return (
                      <button
                        key={bk.id}
                        type="button"
                        className={selected ? 'btn-primary' : 'btn-secondary'}
                        style={{
                          padding: '8px 10px',
                          textAlign: 'left',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 2,
                        }}
                        onClick={() => setAppearance((prev) => ({ ...prev, bikeArchetype: bk.id }))}
                      >
                        <strong style={{ fontSize: 12 }}>{bk.title}</strong>
                        <span style={{ fontSize: 10, opacity: 0.8 }}>{bk.subtitle}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Athlete Appearance Swatches + Hair + Weather Apparel Override */}
              <div className="config-grid config-grid-3">
                <div className="config-field">
                  <span className="config-label">Skin Tone (SSS)</span>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {SKIN_TONES.map((st) => (
                      <button
                        key={st.hex}
                        type="button"
                        title={st.label}
                        onClick={() => setAppearance((prev) => ({ ...prev, skinToneHex: st.hex }))}
                        style={{
                          width: 24,
                          height: 24,
                          borderRadius: '50%',
                          background: st.hex,
                          border: appearance.skinToneHex === st.hex ? '2px solid #38bdf8' : '1px solid rgba(255,255,255,0.25)',
                          cursor: 'pointer',
                        }}
                      />
                    ))}
                  </div>
                </div>

                <div className="config-field">
                  <span className="config-label">Hair Color &amp; Style</span>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    {HAIR_COLORS.map((hc) => (
                      <button
                        key={hc.hex}
                        type="button"
                        title={hc.label}
                        onClick={() => setAppearance((prev) => ({ ...prev, hairColorHex: hc.hex }))}
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: '50%',
                          background: hc.hex,
                          border: appearance.hairColorHex === hc.hex ? '2px solid #38bdf8' : '1px solid rgba(255,255,255,0.25)',
                          cursor: 'pointer',
                        }}
                      />
                    ))}
                    <select
                      className="config-input"
                      style={{ flex: 1, padding: '4px 6px', fontSize: 11 }}
                      value={appearance.hairStyle}
                      onChange={(e) => setAppearance((prev) => ({ ...prev, hairStyle: e.target.value as HairStyleId }))}
                    >
                      <option value="auto">Auto ({sex === 'female' ? 'Ponytail' : 'Short'})</option>
                      <option value="short">Short</option>
                      <option value="ponytail">Ponytail</option>
                    </select>
                  </div>
                </div>

                <div className="config-field">
                  <span className="config-label">Weather Apparel Layering</span>
                  <select
                    className="config-input"
                    value={appearance.weatherKitMode}
                    onChange={(e) =>
                      setAppearance((prev) => ({ ...prev, weatherKitMode: e.target.value as WeatherKitMode }))
                    }
                  >
                    <option value="auto">Auto (Matches Live Weather)</option>
                    <option value="summer">Summer Short-Sleeve Kit</option>
                    <option value="cool">Spring/Autumn Arm &amp; Leg Warmers</option>
                    <option value="rain">Waterproof Rain Shell (Regenjacke)</option>
                    <option value="winter">Winter Thermal Jacket + Tights + Overshoes</option>
                  </select>
                </div>

                <div className="config-field">
                  <span className="config-label">Aero Helmet Paint</span>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {HELMET_COLORS.map((hc) => (
                      <button
                        key={hc.hex}
                        type="button"
                        title={hc.label}
                        onClick={() => setAppearance((prev) => ({ ...prev, helmetHex: hc.hex }))}
                        style={{
                          width: 24,
                          height: 24,
                          borderRadius: 6,
                          background: hc.hex,
                          border: appearance.helmetHex === hc.hex ? '2px solid #38bdf8' : '1px solid rgba(255,255,255,0.25)',
                          cursor: 'pointer',
                        }}
                      />
                    ))}
                  </div>
                </div>

                <div className="config-field">
                  <span className="config-label">Bike Frame Colorway</span>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {BIKE_PAINTS.map((bp) => (
                      <button
                        key={bp.hex}
                        type="button"
                        title={bp.label}
                        onClick={() => setAppearance((prev) => ({ ...prev, bikePaintHex: bp.hex }))}
                        style={{
                          width: 24,
                          height: 24,
                          borderRadius: 6,
                          background: bp.hex,
                          border: appearance.bikePaintHex === bp.hex ? '2px solid #38bdf8' : '1px solid rgba(255,255,255,0.25)',
                          cursor: 'pointer',
                        }}
                      />
                    ))}
                  </div>
                </div>

                <div className="config-field">
                  <span className="config-label">Eyewear Lens Tint</span>
                  <select
                    className="config-input"
                    value={appearance.eyewearTint}
                    onChange={(e) =>
                      setAppearance((prev) => ({ ...prev, eyewearTint: e.target.value as EyewearTintId }))
                    }
                  >
                    <option value="auto">Auto Photochromic (Clear at Night/Rain)</option>
                    <option value="blue_mirror">Glacier Blue Mirror</option>
                    <option value="ruby">Alpine Ruby Prizm</option>
                    <option value="gold">Bernina Gold Iridium</option>
                    <option value="clear">Clear All-Weather</option>
                  </select>
                </div>

                <div className="config-field">
                  <span className="config-label">Wheels &amp; Tire Sidewall</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <select
                      className="config-input"
                      style={{ flex: 1, fontSize: 11 }}
                      value={appearance.wheelDepthMm}
                      onChange={(e) =>
                        setAppearance((prev) => ({ ...prev, wheelDepthMm: e.target.value as WheelDepthId }))
                      }
                    >
                      <option value="auto">Rim: Auto</option>
                      <option value="32">32 mm Climb</option>
                      <option value="50">50 mm Aero</option>
                      <option value="65">65 mm Deep</option>
                    </select>
                    <select
                      className="config-input"
                      style={{ flex: 1, fontSize: 11 }}
                      value={appearance.tireSidewall}
                      onChange={(e) =>
                        setAppearance((prev) => ({ ...prev, tireSidewall: e.target.value as TireSidewallId }))
                      }
                    >
                      <option value="auto">Tire: Auto</option>
                      <option value="black">Black Pro</option>
                      <option value="tan_wall">Tan-Wall</option>
                    </select>
                  </div>
                </div>

                <div className="config-field">
                  <span className="config-label">Live Athlete Gestures</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ flex: 1, fontSize: 11, padding: '6px 8px' }}
                      onClick={() => onTriggerAction?.('drink')}
                    >
                      Sip Bidon (D)
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ flex: 1, fontSize: 11, padding: '6px 8px' }}
                      onClick={() => onTriggerAction?.('celebrate')}
                    >
                      Salute (V)
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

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
                setAppearance({ ...DEFAULT_RIDER_APPEARANCE });
              }}
            >
              Reset Defaults
            </button>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn-secondary" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn-primary">
                Save &amp; Apply Live
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
