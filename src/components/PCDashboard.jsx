import { useEffect, useRef, useState, useCallback } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { io } from 'socket.io-client';

const ICE_SERVERS = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

export default function PCDashboard() {
  const videoRef = useRef(null);
  const pcRef = useRef(null);
  const socketRef = useRef(null);
  const containerRef = useRef(null);

  const [mobileUrl, setMobileUrl] = useState('');
  const [isTrusted, setIsTrusted] = useState(false);
  const [status, setStatus] = useState('waiting');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [resolution, setResolution] = useState('');
  const [bitrate, setBitrate] = useState('');

  useEffect(() => {
    fetch('/api/network-info')
      .then((r) => r.json())
      .then((data) => {
        setMobileUrl(data.mobileUrl);
        setIsTrusted(data.isTrusted);
      })
      .catch(() => {});
  }, []);

  const createPC = useCallback(() => {
    if (pcRef.current) pcRef.current.close();
    const pc = new RTCPeerConnection(ICE_SERVERS);
    pc.onicecandidate = e => { if (e.candidate && socketRef.current) socketRef.current.emit('ice-candidate', e.candidate); };
    pc.ontrack = e => {
      if (videoRef.current && e.streams[0]) {
        videoRef.current.srcObject = e.streams[0];
        setStatus('connected');
        const t = e.streams[0].getVideoTracks()[0];
        if (t) { const s = t.getSettings(); setResolution(`${s.width||'?'}×${s.height||'?'}`); }
      }
    };
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed') setStatus('disconnected');
    };
    pcRef.current = pc;
    return pc;
  }, []);

  useEffect(() => {
    const socket = io({ transports: ['websocket'] });
    socketRef.current = socket;
    socket.on('connect', () => socket.emit('register', 'pc'));
    socket.on('mobile-ready', () => setStatus('connecting'));
    socket.on('offer', async (offer) => {
      setStatus('connecting');
      const pc = createPC();
      await pc.setRemoteDescription(new RTCSessionDescription(offer));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit('answer', answer);
    });
    socket.on('ice-candidate', async (c) => {
      if (pcRef.current) try { await pcRef.current.addIceCandidate(new RTCIceCandidate(c)); } catch(e) { console.warn(e); }
    });
    socket.on('mobile-disconnected', () => {
      setStatus('disconnected');
      if (videoRef.current) videoRef.current.srcObject = null;
      setResolution(''); setBitrate('');
    });
    return () => { socket.disconnect(); if (pcRef.current) pcRef.current.close(); };
  }, [createPC]);

  useEffect(() => {
    if (status !== 'connected') return;
    let prevBytes = 0, prevTime = Date.now();
    const interval = setInterval(async () => {
      if (!pcRef.current) return;
      const stats = await pcRef.current.getStats();
      stats.forEach(r => {
        if (r.type === 'inbound-rtp' && r.kind === 'video') {
          const now = Date.now(), elapsed = (now - prevTime) / 1000;
          if (elapsed > 0 && prevBytes > 0) setBitrate(`${Math.round(((r.bytesReceived - prevBytes) * 8) / elapsed / 1000)} kbps`);
          prevBytes = r.bytesReceived || 0; prevTime = now;
          if (r.frameWidth && r.frameHeight) setResolution(`${r.frameWidth}×${r.frameHeight}`);
        }
      });
    }, 2000);
    return () => clearInterval(interval);
  }, [status]);

  const toggleFullscreen = () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) containerRef.current.requestFullscreen().then(() => setIsFullscreen(true));
    else document.exitFullscreen().then(() => setIsFullscreen(false));
  };

  useEffect(() => {
    const h = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', h);
    return () => document.removeEventListener('fullscreenchange', h);
  }, []);

  const statusMap = {
    waiting: { label: 'Waiting for phone', color: '#f59e0b', pulse: true },
    connecting: { label: 'Connecting...', color: '#3b82f6', pulse: true },
    connected: { label: 'Live', color: '#10b981', pulse: false },
    disconnected: { label: 'Disconnected', color: '#ef4444', pulse: false },
  };
  const cur = statusMap[status];

  return (
    <div className="dashboard">
      <header className="dashboard-header">
        <div className="logo">
          <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="2"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
          <h1>V-Cam</h1>
        </div>
        <div className="status-badge" data-status={status}>
          <span className={`status-dot ${cur.pulse ? 'pulse' : ''}`} style={{ background: cur.color }} />
          <span className="status-label">{cur.label}</span>
        </div>
      </header>
      <main className="dashboard-main">
        <div className="video-section" ref={containerRef}>
          <div className={`video-container ${status === 'connected' ? 'active' : ''}`}>
            <video ref={videoRef} autoPlay playsInline muted className="video-feed" />
            {status !== 'connected' && (
              <div className="video-placeholder">
                <svg viewBox="0 0 24 24" width="64" height="64" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.3"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
                <p className="placeholder-text">
                  {status === 'waiting' && 'Scan the QR code with your phone to begin'}
                  {status === 'connecting' && 'Establishing peer connection...'}
                  {status === 'disconnected' && 'Phone disconnected. Scan QR to reconnect.'}
                </p>
              </div>
            )}
            {status === 'connected' && (
              <div className="video-overlay">
                <div className="video-stats">
                  {resolution && <span className="stat">{resolution}</span>}
                  {bitrate && <span className="stat">{bitrate}</span>}
                </div>
                <button className="fullscreen-btn" onClick={toggleFullscreen} title="Fullscreen">
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
                    {isFullscreen
                      ? <path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/>
                      : <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>
                    }
                  </svg>
                </button>
              </div>
            )}
          </div>
        </div>
        <aside className="qr-panel">
          <div className="qr-card">
            <h2>Connect Your Phone</h2>
            <p className="qr-instruction">Scan this QR code with your Android phone camera</p>
            {mobileUrl ? (
              <div className="qr-wrapper"><QRCodeSVG value={mobileUrl} size={220} level="H" bgColor="transparent" fgColor="#ffffff" /></div>
            ) : (
              <div className="qr-loading"><div className="spinner" /><p>Detecting network...</p></div>
            )}
            {mobileUrl && <div className="qr-url"><span className="url-label">Or open manually:</span><code className="url-value">{mobileUrl}</code></div>}
          </div>
          <div className="steps-card">
            <h3>How to Connect</h3>
            <ol className="steps-list">
              <li className={status !== 'waiting' ? 'completed' : ''}><span className="step-num">1</span><span>Same Wi-Fi network as this PC</span></li>
              <li className={status === 'connected' ? 'completed' : ''}><span className="step-num">2</span><span>Scan QR or open URL on phone</span></li>
              <li className={status === 'connected' ? 'completed' : ''}><span className="step-num">3</span><span>Allow camera permission</span></li>
            </ol>
            <div className="troubleshoot-tip">
              {isTrusted ? (
                <span style={{ color: '#10b981' }}>
                  <strong>✔ Trusted Connection:</strong> Your phone will recognize this as a secure website. No security flags required!
                </span>
              ) : (
                <span>
                  <strong>Note:</strong> Using local IP. If camera fails, enable <code>#unsafely-treat-insecure-origin-as-secure</code> in phone browser flags.
                </span>
              )}
            </div>
          </div>
        </aside>
      </main>
    </div>
  );
}
