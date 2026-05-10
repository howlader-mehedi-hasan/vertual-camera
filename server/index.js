import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import os from 'os';
import localtunnel from 'localtunnel';

const app = express();
const server = createServer(app);
const PORT = 3001;
const VITE_PORT = 5173;

let publicUrl = '';

const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
});

// ─── Detect Local IPv4 Address ───────────────────────────────────────────────
function getLocalIPv4() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

// ─── REST API ────────────────────────────────────────────────────────────────
app.get('/api/network-info', (req, res) => {
  const localIP = getLocalIPv4();
  res.json({
    ip: localIP,
    port: VITE_PORT,
    mobileUrl: publicUrl ? `${publicUrl}/mobile` : `http://${localIP}:${VITE_PORT}/mobile`,
    isTrusted: !!publicUrl
  });
});

// ─── Socket.io Signaling ─────────────────────────────────────────────────────
let pcSocket = null;
let mobileSocket = null;

io.on('connection', (socket) => {
  console.log(`[Socket.io] Client connected: ${socket.id}`);

  // ── Role Registration ──
  socket.on('register', (role) => {
    if (role === 'pc') {
      pcSocket = socket;
      console.log(`[Signal] PC registered: ${socket.id}`);
      // If mobile is already connected, notify PC
      if (mobileSocket) {
        socket.emit('mobile-ready');
      }
    } else if (role === 'mobile') {
      mobileSocket = socket;
      console.log(`[Signal] Mobile registered: ${socket.id}`);
      // Notify PC that mobile is ready
      if (pcSocket) {
        pcSocket.emit('mobile-ready');
      }
    }
  });

  // ── WebRTC Signaling Relay ──
  socket.on('offer', (data) => {
    console.log(`[Signal] Offer from ${socket.id}`);
    if (pcSocket && pcSocket.id !== socket.id) {
      pcSocket.emit('offer', data);
    }
  });

  socket.on('answer', (data) => {
    console.log(`[Signal] Answer from ${socket.id}`);
    if (mobileSocket && mobileSocket.id !== socket.id) {
      mobileSocket.emit('answer', data);
    }
  });

  socket.on('ice-candidate', (data) => {
    // Relay ICE candidates to the other peer
    if (socket === pcSocket && mobileSocket) {
      mobileSocket.emit('ice-candidate', data);
    } else if (socket === mobileSocket && pcSocket) {
      pcSocket.emit('ice-candidate', data);
    }
  });

  // ── Camera Control (PC -> Mobile) ──
  socket.on('switch-camera', (data) => {
    if (mobileSocket) {
      mobileSocket.emit('switch-camera', data);
    }
  });

  // ── Disconnect ──
  socket.on('disconnect', () => {
    console.log(`[Socket.io] Client disconnected: ${socket.id}`);
    if (socket === pcSocket) {
      pcSocket = null;
      if (mobileSocket) mobileSocket.emit('pc-disconnected');
    }
    if (socket === mobileSocket) {
      mobileSocket = null;
      if (pcSocket) pcSocket.emit('mobile-disconnected');
    }
  });
});

// ─── Start Server ────────────────────────────────────────────────────────────
server.listen(PORT, '0.0.0.0', async () => {
  const ip = getLocalIPv4();
  
  console.log('  [Tunnel] Starting trusted tunnel...');
  try {
    const tunnel = await localtunnel({ port: VITE_PORT });
    publicUrl = tunnel.url;
    console.log(`  [Tunnel] Trusted URL: ${publicUrl}`);
    
    tunnel.on('close', () => {
      console.log('  [Tunnel] Closed');
      publicUrl = '';
    });
  } catch (err) {
    console.error('  [Tunnel] Failed to start:', err.message);
  }

  console.log('');
  console.log('  ╔══════════════════════════════════════════════╗');
  console.log('  ║          V-CAM  Signaling Server             ║');
  console.log('  ╠══════════════════════════════════════════════╣');
  console.log(`  ║  Local:   http://localhost:${PORT}              ║`);
  console.log(`  ║  Network: http://${ip}:${PORT}         ║`);
  if (publicUrl) {
    console.log(`  ║  Trusted: ${publicUrl.padEnd(35)}║`);
  }
  console.log('  ╚══════════════════════════════════════════════╝');
  console.log('');
});
