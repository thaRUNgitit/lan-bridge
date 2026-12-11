const os = require('os');
const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { exec } = require('child_process');
const express = require('express');
const multer = require('multer');
const qrcode = require('qrcode-terminal');
const QRCode = require('qrcode');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const MAX_CLIPBOARD_ITEMS = 20;
const MAX_TEXT_LENGTH = 20000;
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB
const FILE_TTL_MS = Number(process.env.FILE_TTL_MS) || 60 * 60 * 1000; // 1 hour
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const COOKIE_NAME = 'lan_bridge_token';
const MAX_PIN_ATTEMPTS = 5;
const LOCKOUT_MS = 30 * 1000;
const UPLOADS_DIR = path.join(__dirname, 'uploads');

const PIN = /^\d{4}$/.test(process.env.PIN || '')
  ? process.env.PIN
  : String(crypto.randomInt(0, 10000)).padStart(4, '0');

// Ensure uploads/ exists
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

/**
 * Detect non-internal IPv4 addresses on this machine.
 * Prioritizes Wi-Fi / Ethernet adapters over virtual adapters (WSL, VMware, etc.).
 */
function getLanCandidates() {
  const interfaces = os.networkInterfaces();
  const candidates = [];
  const virtualPattern = /vethernet|wsl|virtualbox|vmware|hyper-v|docker|vbox|loopback|tailscale|zerotier/i;
  const preferredPattern = /wi-fi|wifi|wlan|ethernet/i;

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;

    for (const iface of entries) {
      const isIPv4 = iface.family === 'IPv4' || iface.family === 4;
      if (!isIPv4 || iface.internal) continue;

      let score = 0;
      if (preferredPattern.test(name)) score += 2;
      if (iface.address.startsWith('192.168.')) score += 2;
      else if (iface.address.startsWith('10.') || iface.address.startsWith('172.')) score += 1;
      if (virtualPattern.test(name)) score -= 3;

      candidates.push({ name, address: iface.address, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

const app = express();
const server = http.createServer(app);
server.requestTimeout = 0; // Allow large multi-GB uploads over slower Wi-Fi
const wss = new WebSocketServer({ server });

// In-memory clipboard history (newest first) & active PIN sessions
const clipboardHistory = [];
const activeTokens = new Set();
const failedAttempts = new Map();

function parseCookies(cookieHeader = '') {
  const cookies = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

function isLocalhostRequest(req) {
  const ip = req.socket?.remoteAddress || req.ip || '';
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function isAuthenticatedRequest(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies[COOKIE_NAME];
  return Boolean(token && activeTokens.has(token));
}

function requireAuth(req, res, next) {
  if (!isAuthenticatedRequest(req)) {
    return res.status(401).json({ error: 'PIN authentication required.' });
  }
  next();
}

function verifyPin(input) {
  const candidate = String(input || '').trim();
  if (candidate.length !== PIN.length) return false;
  return crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(PIN));
}

function broadcast(payload) {
  const data = JSON.stringify(payload);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(data);
    }
  }
}

wss.on('connection', (ws, req) => {
  if (!isAuthenticatedRequest(req)) {
    ws.close(4001, 'Unauthorized');
    return;
  }

  ws.isHost = isLocalhostRequest(req);

  // Send existing clipboard history to newly connected device
  ws.send(JSON.stringify({ type: 'history', items: clipboardHistory }));

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'clipboard' && typeof msg.text === 'string') {
      const text = msg.text.slice(0, MAX_TEXT_LENGTH);
      if (!text.trim()) return;

      const item = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        text,
        createdAt: new Date().toISOString(),
      };

      clipboardHistory.unshift(item);
      if (clipboardHistory.length > MAX_CLIPBOARD_ITEMS) {
        clipboardHistory.pop();
      }

      broadcast({ type: 'clipboard', item });
    } else if (msg.type === 'clear' && ws.isHost) {
      clipboardHistory.length = 0;
      broadcast({ type: 'history', items: [] });
    }
  });
});

function getDisplayName(storedName) {
  return storedName.replace(/^\d+-/, '');
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const base = path.basename(file.originalname).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    cb(null, `${Date.now()}-${base || 'file'}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE_BYTES },
});

// Serve static frontend files from the public/ directory
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

// Basic health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', port: PORT });
});

// Check whether current browser has a valid PIN session (auto-unlocks localhost)
app.get('/api/auth/status', (req, res) => {
  if (isAuthenticatedRequest(req)) {
    return res.json({ authenticated: true });
  }

  if (isLocalhostRequest(req)) {
    const token = crypto.randomBytes(24).toString('hex');
    activeTokens.add(token);
    res.setHeader(
      'Set-Cookie',
      `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax`
    );
    return res.json({ authenticated: true });
  }

  res.json({ authenticated: false });
});

// Return LAN URL, PIN, and QR code DataURL for authenticated devices
app.get('/api/host-info', requireAuth, async (req, res) => {
  const primary = getLanCandidates()[0];
  const lanUrl = primary ? `http://${primary.address}:${PORT}` : `http://localhost:${PORT}`;
  let qrDataUrl = '';
  try {
    qrDataUrl = await QRCode.toDataURL(lanUrl, { width: 180, margin: 1 });
  } catch {
    qrDataUrl = '';
  }
  res.json({ lanUrl, pin: PIN, isHost: isLocalhostRequest(req), qrDataUrl });
});

// Cleanly stop the server (only allowed from localhost)
app.post('/api/shutdown', requireAuth, (req, res) => {
  if (!isLocalhostRequest(req)) {
    return res.status(403).json({ error: 'Only the host laptop can stop the server.' });
  }
  res.json({ ok: true });
  setTimeout(() => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  }, 100);
});

// Verify 4-digit PIN and issue an HttpOnly session cookie
app.post('/api/auth', (req, res) => {
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const record = failedAttempts.get(ip);

  if (record && record.lockedUntil > now) {
    const waitSec = Math.ceil((record.lockedUntil - now) / 1000);
    return res.status(429).json({ error: `Too many attempts. Try again in ${waitSec}s.` });
  }

  if (!verifyPin(req.body && req.body.pin)) {
    const count = (record ? record.count : 0) + 1;
    const lockedUntil = count >= MAX_PIN_ATTEMPTS ? now + LOCKOUT_MS : 0;
    failedAttempts.set(ip, { count: lockedUntil ? 0 : count, lockedUntil });
    return res.status(401).json({ error: 'Incorrect 4-digit PIN.' });
  }

  failedAttempts.delete(ip);
  const token = crypto.randomBytes(24).toString('hex');
  activeTokens.add(token);

  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax`
  );
  res.json({ authenticated: true });
});

// Upload one or more files to uploads/
app.post('/api/upload', requireAuth, upload.array('files', 20), (req, res) => {
  if (!req.files || req.files.length === 0) {
    return res.status(400).json({ error: 'No files uploaded.' });
  }

  broadcast({ type: 'files-updated' });

  const uploaded = req.files.map((f) => ({
    name: f.filename,
    displayName: getDisplayName(f.filename),
    size: f.size,
  }));

  res.status(201).json({ files: uploaded });
});

// List shared files in uploads/
app.get('/api/files', requireAuth, async (req, res) => {
  try {
    const entries = await fs.promises.readdir(UPLOADS_DIR);
    const files = [];

    for (const name of entries) {
      if (name.startsWith('.')) continue;
      const fullPath = path.join(UPLOADS_DIR, name);
      const stat = await fs.promises.stat(fullPath);
      if (!stat.isFile()) continue;

      files.push({
        name,
        displayName: getDisplayName(name),
        size: stat.size,
        createdAt: stat.mtime.toISOString(),
      });
    }

    files.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json({ files });
  } catch (err) {
    res.status(500).json({ error: 'Failed to list files.' });
  }
});

// Download a specific file from uploads/
app.get('/api/files/:filename', requireAuth, (req, res) => {
  const safeName = path.basename(req.params.filename);
  const fullPath = path.resolve(UPLOADS_DIR, safeName);

  if (!fullPath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(fullPath)) {
    return res.status(404).json({ error: 'File not found.' });
  }

  res.download(fullPath, getDisplayName(safeName));
});

// Delete a specific file from uploads/ (host laptop only)
app.delete('/api/files/:filename', requireAuth, async (req, res) => {
  if (!isLocalhostRequest(req)) {
    return res.status(403).json({ error: 'Only the host laptop can delete files.' });
  }

  const safeName = path.basename(req.params.filename);
  const fullPath = path.resolve(UPLOADS_DIR, safeName);

  if (!fullPath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(fullPath)) {
    return res.status(404).json({ error: 'File not found.' });
  }

  try {
    await fs.promises.unlink(fullPath);
    broadcast({ type: 'files-updated' });
    res.json({ deleted: true });
  } catch {
    res.status(500).json({ error: 'Failed to delete file.' });
  }
});

// Handle Multer upload errors cleanly as JSON
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.message });
  }
  next(err);
});

async function cleanupOldFiles() {
  try {
    const entries = await fs.promises.readdir(UPLOADS_DIR);
    const cutoff = Date.now() - FILE_TTL_MS;
    let removed = 0;

    for (const name of entries) {
      if (name.startsWith('.')) continue;
      const fullPath = path.join(UPLOADS_DIR, name);
      const stat = await fs.promises.stat(fullPath);
      if (stat.isFile() && stat.mtimeMs < cutoff) {
        await fs.promises.unlink(fullPath);
        removed += 1;
      }
    }

    if (removed > 0) {
      console.log(`  [Cleanup] Removed ${removed} expired file(s) from uploads/.`);
      broadcast({ type: 'files-updated' });
    }
  } catch {
    // Ignore transient cleanup errors
  }
}

cleanupOldFiles();
setInterval(cleanupOldFiles, CLEANUP_INTERVAL_MS).unref();

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    if (process.argv.includes('--open')) {
      exec(`start "" "http://localhost:${PORT}"`);
    }
    process.exit(0);
  }
  throw err;
});

server.listen(PORT, HOST, () => {
  const candidates = getLanCandidates();
  const primary = candidates[0];
  const lanUrl = primary ? `http://${primary.address}:${PORT}` : `http://localhost:${PORT}`;

  console.log('\n========================================');
  console.log('  LAN Bridge Server is running!');
  console.log('========================================');
  console.log(`  Local:   http://localhost:${PORT}`);

  if (primary) {
    console.log(`  Network: ${lanUrl} (${primary.name})`);
  } else {
    console.log('  Network: No active Wi-Fi/LAN IPv4 address detected.');
  }

  console.log(`  PIN:     ${PIN}`);

  if (candidates.length > 1) {
    console.log('\n  Other detected interfaces:');
    for (const alt of candidates.slice(1)) {
      console.log(`   - http://${alt.address}:${PORT} (${alt.name})`);
    }
  }

  if (primary) {
    console.log('\n  Scan this QR code with your phone:\n');
    qrcode.generate(lanUrl, { small: true });
  }

  console.log('  Press Ctrl+C to stop the server.\n');

  if (process.argv.includes('--open')) {
    exec(`start "" "http://localhost:${PORT}"`);
  }
});
