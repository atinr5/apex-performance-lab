const fs = require('fs');
const path = require('path');

const DEFAULT_DATA_DIR = path.join(__dirname, '..', 'data');
let cachedDir = null;
let usedFallback = false;

function isDirWritable(dir) {
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK);
    // Verify we can actually create & remove a temp probe file
    const probe = path.join(dir, `.write_probe_${process.pid}_${Date.now()}`);
    fs.writeFileSync(probe, 'ok', 'utf-8');
    fs.unlinkSync(probe);
    return true;
  } catch (err) {
    return false;
  }
}

function getDataDir() {
  if (cachedDir) return cachedDir;
  const requested = (process.env.DATA_DIR || '').trim();
  if (requested) {
    if (isDirWritable(requested)) {
      cachedDir = requested;
      usedFallback = false;
      return cachedDir;
    }
    console.warn(
      `[Apex DataDir] DATA_DIR="${requested}" is not writable. Falling back to "${DEFAULT_DATA_DIR}". Attach a Render Persistent Disk at ${requested} for durable storage across redeploys.`
    );
    usedFallback = true;
  }
  if (!fs.existsSync(DEFAULT_DATA_DIR)) {
    fs.mkdirSync(DEFAULT_DATA_DIR, { recursive: true, mode: 0o700 });
  }
  cachedDir = DEFAULT_DATA_DIR;
  return cachedDir;
}

function isUsingFallbackDataDir() {
  getDataDir();
  return usedFallback;
}

module.exports = { getDataDir, isUsingFallbackDataDir };
