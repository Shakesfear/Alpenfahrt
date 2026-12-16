import { parseZwoXml, type ParsedWorkout } from './zwoCodec.js';

const RAW_BUILTIN_ZWOS: Array<{ id: string; category: string; xml: string }> = [
  {
    id: 'builtin-active-recovery',
    category: 'Recovery',
    xml: `<?xml version="1.0" encoding="UTF-8"?>
<workout_file>
  <author>AlpenRide Sports Science</author>
  <name>Alpine Active Recovery Spin</name>
  <description>Gentle high-cadence Zone 1-2 flush to boost blood flow and clear fatigue between key sessions.</description>
  <sportType>bike</sportType>
  <tags><tag name="Recovery" /><tag name="Z1" /></tags>
  <workout>
    <Warmup Duration="300" PowerLow="0.40" PowerHigh="0.52" Cadence="85">
      <textevent timeoffset="10" message="Keep legs light and relaxed — today is purely about blood flow." />
    </Warmup>
    <SteadyState Duration="1200" Power="0.54" Cadence="90">
      <textevent timeoffset="30" message="Smooth 90 rpm circles. Avoid pushing big gears." />
      <textevent timeoffset="600" message="Halfway through recovery spin — heart rate should stay easy in Z1-Z2." />
    </SteadyState>
    <SteadyState Duration="300" Power="0.60" Cadence="92">
      <textevent timeoffset="10" message="Brief aerobic opener to keep legs supple." />
    </SteadyState>
    <Cooldown Duration="300" PowerLow="0.54" PowerHigh="0.38" Cadence="85">
      <textevent timeoffset="15" message="Easy spin down. Hydrate and refuel well!" />
    </Cooldown>
  </workout>
</workout_file>`,
  },
  {
    id: 'builtin-polarized-z2-60',
    category: 'Endurance',
    xml: `<?xml version="1.0" encoding="UTF-8"?>
<workout_file>
  <author>AlpenRide Sports Science</author>
  <name>Polarized Z2 Aerobic Base (60m)</name>
  <description>Classic Seiler Zone 1/Coggan Zone 2 mitochondrial density ride with subtle cadence drills.</description>
  <sportType>bike</sportType>
  <tags><tag name="Endurance" /><tag name="Polarized" /><tag name="Z2" /></tags>
  <workout>
    <Warmup Duration="480" PowerLow="0.45" PowerHigh="0.65" Cadence="85">
      <textevent timeoffset="15" message="Ease into Zone 2 — conversational breathing all session." />
    </Warmup>
    <SteadyState Duration="900" Power="0.66" Cadence="88">
      <textevent timeoffset="20" message="Settle into steady aerobic cruise at 66% FTP." />
    </SteadyState>
    <SteadyState Duration="900" Power="0.70" Cadence="92">
      <textevent timeoffset="20" message="Slightly higher cadence (92 rpm) — crisp pedaling efficiency." />
    </SteadyState>
    <SteadyState Duration="900" Power="0.67" Cadence="85">
      <textevent timeoffset="20" message="Final endurance block — keep shoulders relaxed and posture steady." />
    </SteadyState>
    <Cooldown Duration="420" PowerLow="0.64" PowerHigh="0.42" Cadence="85">
      <textevent timeoffset="15" message="Great aerobic base work! Spin down gently." />
    </Cooldown>
  </workout>
</workout_file>`,
  },
  {
    id: 'builtin-sweet-spot-2x20',
    category: 'Sweet Spot',
    xml: `<?xml version="1.0" encoding="UTF-8"?>
<workout_file>
  <author>AlpenRide Sports Science</author>
  <name>2x20 Classic Sweet Spot</name>
  <description>Time-efficient aerobic threshold builder: two 20-minute blocks at 88-92% FTP for maximum muscular endurance gains.</description>
  <sportType>bike</sportType>
  <tags><tag name="Sweet Spot" /><tag name="FTP" /></tags>
  <workout>
    <Warmup Duration="600" PowerLow="0.45" PowerHigh="0.78" Cadence="88">
      <textevent timeoffset="15" message="Gradual 10-minute progressive warmup before 2x20 Sweet Spot." />
      <textevent timeoffset="540" message="1 minute to first Sweet Spot block — grab a sip of water!" />
    </Warmup>
    <SteadyState Duration="1200" Power="0.89" Cadence="90">
      <textevent timeoffset="10" message="Block 1/2: Hold smooth 89% FTP. Comfortably hard!" />
      <textevent timeoffset="600" message="Halfway through Block 1 — relax grip on the hoods." />
      <textevent timeoffset="1140" message="Final 60 seconds of Block 1 — stay strong!" />
    </SteadyState>
    <SteadyState Duration="360" Power="0.52" Cadence="85">
      <textevent timeoffset="15" message="6-minute active recovery. Shake out legs and drink." />
      <textevent timeoffset="330" message="30 seconds until Block 2!" />
    </SteadyState>
    <SteadyState Duration="1200" Power="0.91" Cadence="90">
      <textevent timeoffset="10" message="Block 2/2: Slightly firmer at 91% FTP. Focus on smooth cadence." />
      <textevent timeoffset="600" message="10 minutes left — deep rhythmic breathing." />
      <textevent timeoffset="1140" message="Last minute of work — nail the finish!" />
    </SteadyState>
    <Cooldown Duration="360" PowerLow="0.62" PowerHigh="0.40" Cadence="85">
      <textevent timeoffset="15" message="Awesome Sweet Spot session complete!" />
    </Cooldown>
  </workout>
</workout_file>`,
  },
  {
    id: 'builtin-over-unders',
    category: 'Threshold',
    xml: `<?xml version="1.0" encoding="UTF-8"?>
<workout_file>
  <author>AlpenRide Sports Science</author>
  <name>Swiss Pass Over-Unders (3x12m)</name>
  <description>Trains lactate shuttling right across your FTP threshold: 2 min just below (93%) alternating with 1 min above (106%).</description>
  <sportType>bike</sportType>
  <tags><tag name="Threshold" /><tag name="Lactate" /><tag name="FTP" /></tags>
  <workout>
    <Warmup Duration="600" PowerLow="0.45" PowerHigh="0.80" Cadence="90">
      <textevent timeoffset="15" message="Warm up well — Over-Unders teach your body to clear lactate under load." />
    </Warmup>
    <IntervalsT Repeat="4" OnDuration="60" OffDuration="120" OnPower="1.06" OffPower="0.93" Cadence="95" CadenceResting="88">
      <textevent timeoffset="5" message="Set 1: Surge above threshold, then keep pressure on during the Under!" />
    </IntervalsT>
    <SteadyState Duration="300" Power="0.50" Cadence="85">
      <textevent timeoffset="15" message="5 min recovery spin before Set 2." />
    </SteadyState>
    <IntervalsT Repeat="4" OnDuration="60" OffDuration="120" OnPower="1.06" OffPower="0.93" Cadence="95" CadenceResting="88">
      <textevent timeoffset="5" message="Set 2: Smooth transitions on each 1-min surge." />
    </IntervalsT>
    <SteadyState Duration="300" Power="0.50" Cadence="85">
      <textevent timeoffset="15" message="5 min recovery — one final set to go!" />
    </SteadyState>
    <IntervalsT Repeat="4" OnDuration="60" OffDuration="120" OnPower="1.07" OffPower="0.93" Cadence="95" CadenceResting="88">
      <textevent timeoffset="5" message="Final Set! Hold form and clear the burn on every Under." />
    </IntervalsT>
    <Cooldown Duration="360" PowerLow="0.60" PowerHigh="0.40" Cadence="85" />
  </workout>
</workout_file>`,
  },
  {
    id: 'builtin-vo2max-5x4',
    category: 'VO2max',
    xml: `<?xml version="1.0" encoding="UTF-8"?>
<workout_file>
  <author>AlpenRide Sports Science</author>
  <name>Gotthard 5x4m VO2max Builder</name>
  <description>High-yield maximal aerobic uptake intervals (5x4 min at 112% FTP with 4 min easy recovery) to raise your aerobic ceiling.</description>
  <sportType>bike</sportType>
  <tags><tag name="VO2max" /><tag name="Polarized" /><tag name="Climbing" /></tags>
  <workout>
    <Warmup Duration="600" PowerLow="0.45" PowerHigh="0.78" Cadence="90">
      <textevent timeoffset="15" message="10-min warmup followed by two brief leg-openers before 5x4 VO2max." />
    </Warmup>
    <IntervalsT Repeat="2" OnDuration="30" OffDuration="60" OnPower="1.10" OffPower="0.50" Cadence="100" CadenceResting="85" />
    <SteadyState Duration="180" Power="0.55" Cadence="85">
      <textevent timeoffset="150" message="30 seconds to VO2max Interval 1 — aim for 95-100 rpm!" />
    </SteadyState>
    <IntervalsT Repeat="5" OnDuration="240" OffDuration="240" OnPower="1.12" OffPower="0.48" Cadence="96" CadenceResting="85">
      <textevent timeoffset="10" message="Drive oxygen uptake! High cadence keeps muscular strain lower." />
      <textevent timeoffset="245" message="Great rep! Spin super easy during recovery so the next rep hits full power." />
    </IntervalsT>
    <Cooldown Duration="420" PowerLow="0.58" PowerHigh="0.38" Cadence="85">
      <textevent timeoffset="15" message="Massive VO2max stimulus banked — spin down completely." />
    </Cooldown>
  </workout>
</workout_file>`,
  },
  {
    id: 'builtin-micro-40-20',
    category: 'Anaerobic / Race',
    xml: `<?xml version="1.0" encoding="UTF-8"?>
<workout_file>
  <author>AlpenRide Sports Science</author>
  <name>40/20 Race Sharpener (2x10)</name>
  <description>Billat-style micro-intervals (40s at 124% FTP / 20s at 55% FTP) maximize time near VO2max and build crit/road-race surge repeatability.</description>
  <sportType>bike</sportType>
  <tags><tag name="Race" /><tag name="VO2max" /><tag name="Anaerobic" /></tags>
  <workout>
    <Warmup Duration="600" PowerLow="0.45" PowerHigh="0.80" Cadence="90">
      <textevent timeoffset="15" message="Prepare for snappy 40/20 race accelerations!" />
    </Warmup>
    <IntervalsT Repeat="10" OnDuration="40" OffDuration="20" OnPower="1.24" OffPower="0.55" Cadence="100" CadenceResting="85">
      <textevent timeoffset="5" message="Block 1: Stay seated, fast legs on every 40-second surge!" />
    </IntervalsT>
    <SteadyState Duration="360" Power="0.50" Cadence="85">
      <textevent timeoffset="15" message="6-minute full recovery spin between sets." />
      <textevent timeoffset="330" message="30 seconds to Block 2 of 40/20s!" />
    </SteadyState>
    <IntervalsT Repeat="10" OnDuration="40" OffDuration="20" OnPower="1.24" OffPower="0.55" Cadence="100" CadenceResting="85">
      <textevent timeoffset="5" message="Block 2: Empty the tank cleanly — keep cadence crisp!" />
    </IntervalsT>
    <Cooldown Duration="420" PowerLow="0.58" PowerHigh="0.38" Cadence="85" />
  </workout>
</workout_file>`,
  },
  {
    id: 'builtin-alpine-climb-torque',
    category: 'Climbing',
    xml: `<?xml version="1.0" encoding="UTF-8"?>
<workout_file>
  <author>AlpenRide Sports Science</author>
  <name>Susten Pass Climbing Torque (3x10m)</name>
  <description>Sustained sub-threshold alpine climbing blocks alternating seated low-cadence strength (70 rpm) with normal climbing rhythm (88 rpm).</description>
  <sportType>bike</sportType>
  <tags><tag name="Climbing" /><tag name="Threshold" /><tag name="Strength" /></tags>
  <workout>
    <Warmup Duration="600" PowerLow="0.45" PowerHigh="0.76" Cadence="88">
      <textevent timeoffset="15" message="Warmup before 3x10m Alpine Pass Torque climbs." />
    </Warmup>
    <IntervalsT Repeat="3" OnDuration="300" OffDuration="300" OnPower="0.90" OffPower="0.94" Cadence="70" CadenceResting="88">
      <textevent timeoffset="10" message="5 min seated torque at 70 rpm (engaged core, zero knee wobble), then 5 min at 88 rpm!" />
    </IntervalsT>
    <SteadyState Duration="240" Power="0.52" Cadence="90">
      <textevent timeoffset="10" message="Flush the quads with high cadence." />
    </SteadyState>
    <Cooldown Duration="360" PowerLow="0.60" PowerHigh="0.40" Cadence="88" />
  </workout>
</workout_file>`,
  },
  {
    id: 'builtin-ftp-test-20m',
    category: 'FTP Test',
    xml: `<?xml version="1.0" encoding="UTF-8"?>
<workout_file>
  <author>Allen &amp; Coggan Protocol</author>
  <name>Standard 20-Min FTP Test</name>
  <description>Gold-standard Hunter Allen &amp; Andrew Coggan FTP protocol: warmup, 3x1m fast pedals, 5-min anaerobic blowout, 10-min recovery, then 20-min FreeRide all-out test (FTP = 0.95 x 20m avg).</description>
  <sportType>bike</sportType>
  <tags><tag name="FTP Test" /><tag name="Assessment" /></tags>
  <workout>
    <Warmup Duration="600" PowerLow="0.45" PowerHigh="0.68" Cadence="88">
      <textevent timeoffset="15" message="Relaxed 10-minute progressive warmup." />
    </Warmup>
    <IntervalsT Repeat="3" OnDuration="60" OffDuration="60" OnPower="0.85" OffPower="0.55" Cadence="105" CadenceResting="85">
      <textevent timeoffset="5" message="3x1-min high-cadence neuromuscular leg openers." />
    </IntervalsT>
    <SteadyState Duration="300" Power="1.10" Cadence="95">
      <textevent timeoffset="10" message="5-min blowout at ~110% FTP to clear anaerobic contribution before the 20m test." />
    </SteadyState>
    <SteadyState Duration="420" Power="0.50" Cadence="85">
      <textevent timeoffset="15" message="7-minute recovery — ERG will turn OFF for the 20-minute FreeRide test!" />
      <textevent timeoffset="390" message="30 seconds! Pace the first 5 minutes controlled, then build!" />
    </SteadyState>
    <FreeRide Duration="1200" FlatRoad="1">
      <textevent timeoffset="10" message="20-MINUTE FTP TEST GO! ERG is OFF — hold your highest sustainable power!" />
      <textevent timeoffset="600" message="Halfway (10 min left) — keep cadence steady and smooth." />
      <textevent timeoffset="1080" message="Final 2 minutes! Empty everything you have left!" />
    </FreeRide>
    <Cooldown Duration="360" PowerLow="0.55" PowerHigh="0.38" Cadence="85">
      <textevent timeoffset="10" message="Test complete! AlpenRide calculates 95% of your 20-min average as your new eFTP." />
    </Cooldown>
  </workout>
</workout_file>`,
  },
  {
    id: 'builtin-ramp-test',
    category: 'FTP Test',
    xml: `<?xml version="1.0" encoding="UTF-8"?>
<workout_file>
  <author>AlpenRide Sports Science</author>
  <name>MAP Ramp Test (FTP Estimator)</name>
  <description>Progressive 1-minute steps increasing by ~6% FTP every minute until exhaustion. Ride until you cannot hold target cadence — eFTP = 75% of best 1-minute power.</description>
  <sportType>bike</sportType>
  <tags><tag name="FTP Test" /><tag name="Ramp" /></tags>
  <workout>
    <Warmup Duration="300" PowerLow="0.45" PowerHigh="0.55" Cadence="88">
      <textevent timeoffset="15" message="5-min easy warmup. Then 1-min steps climb every minute until exhaustion!" />
    </Warmup>
    <SteadyState Duration="60" Power="0.58" Cadence="90" />
    <SteadyState Duration="60" Power="0.64" Cadence="90" />
    <SteadyState Duration="60" Power="0.70" Cadence="90" />
    <SteadyState Duration="60" Power="0.76" Cadence="90" />
    <SteadyState Duration="60" Power="0.82" Cadence="90" />
    <SteadyState Duration="60" Power="0.88" Cadence="90" />
    <SteadyState Duration="60" Power="0.94" Cadence="92" />
    <SteadyState Duration="60" Power="1.00" Cadence="92">
      <textevent timeoffset="5" message="100% current FTP! Keep spinning smoothly." />
    </SteadyState>
    <SteadyState Duration="60" Power="1.06" Cadence="92" />
    <SteadyState Duration="60" Power="1.12" Cadence="94" />
    <SteadyState Duration="60" Power="1.18" Cadence="94" />
    <SteadyState Duration="60" Power="1.24" Cadence="95">
      <textevent timeoffset="5" message="Deep into VO2max — stay seated and breathe!" />
    </SteadyState>
    <SteadyState Duration="60" Power="1.30" Cadence="95" />
    <SteadyState Duration="60" Power="1.36" Cadence="96" />
    <SteadyState Duration="60" Power="1.42" Cadence="96" />
    <SteadyState Duration="60" Power="1.48" Cadence="98" />
    <SteadyState Duration="60" Power="1.54" Cadence="98" />
    <Cooldown Duration="360" PowerLow="0.52" PowerHigh="0.38" Cadence="85">
      <textevent timeoffset="10" message="Ramp test finished! Spin down gently." />
    </Cooldown>
  </workout>
</workout_file>`,
  },
];

export const BUILTIN_WORKOUTS: ParsedWorkout[] = RAW_BUILTIN_ZWOS.map((item) =>
  parseZwoXml(item.xml, item.id, item.category),
);
