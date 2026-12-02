/**
 * UptimeRobot Monitor Setup Script for MRS SOLAR
 *
 * Provisions HTTPS & Keyword monitors in UptimeRobot using UPTIMEROBOT_API_KEY
 * with alert contacts automatically linked for downtime & recovery notifications.
 *
 * Usage:
 *   node scripts/setup_uptimerobot_monitors.js
 */

import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { ensureUptimeRobotMonitors, fetchUptimeRobotMonitors } from '../backend/utils/uptimeMonitor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '../backend/.env') });

async function run() {
  console.log('\n🛰️ MRS SOLAR - UptimeRobot Monitor Setup\n');
  const res = await ensureUptimeRobotMonitors();

  if (!res.configured) {
    console.log('⚠️ UPTIMEROBOT_API_KEY is not set in backend/.env.');
    console.log('   Configure:');
    console.log('     UPTIMEROBOT_API_KEY=your_main_or_monitor_api_key');
    console.log('     UPTIMEROBOT_FRONTEND_URL=https://mrs-solar-yj6e.vercel.app');
    console.log('     UPTIMEROBOT_BACKEND_HEALTH_URL=https://your-backend-domain/api/health');
    process.exit(0);
  }

  console.log('✅ Provisioning complete:', JSON.stringify(res, null, 2));
  const list = await fetchUptimeRobotMonitors();
  console.log('📡 Active UptimeRobot Monitors:', JSON.stringify(list.monitors, null, 2));
}

run().catch((err) => {
  console.error('Setup error:', err);
  process.exit(1);
});
