// Train the Phase 6 models from recorded job outcomes and print the offline
// report (MAE vs the heuristic on the newest 20% of jobs).
//   npm run ml:train              (uses MONGODB_URI)
//   npm run ml:train -- --min 50  (activate with fewer samples, e.g. a pilot)
require('dotenv').config();
const mongoose = require('mongoose');
const ml = require('../ml');

const index = process.argv.indexOf('--min');
const minSamples = index > 0 ? Number(process.argv[index + 1]) : undefined;

(async () => {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak');
  const reports = await ml.trainAll(minSamples ? { minSamples } : {});
  for (const [name, report] of Object.entries(reports)) {
    if ("aucBaseline" in report) { console.log(`${name}: ${report.samples} labelled jobs · AUC heuristic ${report.aucBaseline ?? "—"} · model ${report.aucModel ?? "—"} (higher is better) · ${report.note}`); continue; }
    console.log(`${name}: ${report.samples} labelled jobs · MAE heuristic ${report.maeBaseline ?? '—'} min · model ${report.maeModel ?? '—'} min · ${report.note}`);
  }
  console.log(`ML_MODE=${ml.mode()} (shadow = predictions are stored for comparison but not shown).`);
  await mongoose.disconnect();
})().catch((error) => { console.error(error); process.exit(1); });
