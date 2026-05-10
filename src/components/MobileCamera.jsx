import { useEffect, useRef, useState, useCallback } from 'react';
import { io } from 'socket.io-client';

const ICE_SERVERS = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

export default function MobileCamera() {
  const videoRef = useRef(null);
  const pcRef = useRef(null);
  const socketRef = useRef(null);
  const streamRef = useRef(null);
  const wakeLockRef = useRef(null);

  const [status, setStatus] = useState('initializing');
  const [cameras, setCameras] = useState([]);
  const [activeCamera, setActiveCamera] = useState(null);
  const [activeLens, setActiveLens] = useState('1x');
  const [powerSaving, setPowerSaving] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [error, setError] = useState('');
  const tapTimerRef = useRef(null);

  // ── Classify camera lenses ──
  const classifyLens = useCallback((label) => {
    const l = (label || '').toLowerCase();
    if (l.includes('ultra') || l.includes('wide') || l.includes('0.5')) return '0.5x';
    if (l.includes('tele') || l.includes('2x') || l.includes('zoom')) return '2x';
    return '1x';
  }, []);

  // ── Enumerate cameras ──
  const enumerateCameras = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices
        .filter(d => d.kind === 'videoinput')
        .map((d, i) => ({
          deviceId: d.deviceId,
          label: d.label || `Camera ${i + 1}`,
          lens: classifyLens(d.label),
        }));

      // Deduplicate lens types — pick first of each
      const seen = new Set();
      const unique = [];
      // Prioritize: back cameras first
      const sorted = videoInputs.filter(c => {
        const l = c.label.toLowerCase();
        return !l.includes('front') && !l.includes('selfie');
      }).concat(videoInputs.filter(c => {
        const l = c.label.toLowerCase();
        return l.includes('front') || l.includes('selfie');
      }));

      for (const cam of sorted) {
        if (!seen.has(cam.lens)) {
          seen.add(cam.lens);
          unique.push(cam);
        }
      }

      setCameras(videoInputs.length > 0 ? videoInputs : []);
      return videoInputs;
    } catch (e) {
      console.error('Enumerate error:', e);
      return [];
    }
  }, [classifyLens]);

  // ── Start camera stream ──
  const startCamera = useCallback(async (deviceId) => {
    try {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
      }

      const constraints = {
        video: {
          width: { ideal: 3840, min: 1920 },
          height: { ideal: 2160, min: 1080 },
          frameRate: { ideal: 30, min: 24 },
          facingMode: 'environment',
        },
        audio: false,
      };

      if (deviceId) {
        constraints.video = { ...constraints.video, deviceId: { exact: deviceId } };
        delete constraints.video.facingMode;
      }

      if (!navigator.mediaDevices) {
        throw new Error('Camera API not available. This is usually because the connection is not secure (must use HTTPS or localhost). For local IP testing, enable the "Unsafely treat insecure origin as secure" flag in your browser.');
      }

      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      streamRef.current = stream;

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }

      setActiveCamera(deviceId || stream.getVideoTracks()[0]?.getSettings()?.deviceId);

      // Re-enumerate with labels after permission
      await enumerateCameras();

      return stream;
    } catch (e) {
      console.error('Camera error:', e);
      setError(`Camera access denied: ${e.message}`);
      return null;
    }
  }, [enumerateCameras]);

  // ── Replace track in peer connection ──
  const replaceTrack = useCallback(async (newStream) => {
    if (!pcRef.current || !newStream) return;
    const newTrack = newStream.getVideoTracks()[0];
    const senders = pcRef.current.getSenders();
    const videoSender = senders.find(s => s.track?.kind === 'video');
    if (videoSender && newTrack) {
      await videoSender.replaceTrack(newTrack);
    }
  }, []);

  // ── Switch camera ──
  const switchCamera = useCallback(async (deviceId, lens) => {
    setActiveLens(lens);
    const stream = await startCamera(deviceId);
    if (stream) await replaceTrack(stream);
  }, [startCamera, replaceTrack]);

  // ── WebRTC + Socket.io ──
  useEffect(() => {
    let mounted = true;

    const init = async () => {
      const stream = await startCamera(null);
      if (!stream || !mounted) return;
      setStatus('ready');

      const socket = io({ transports: ['websocket'] });
      socketRef.current = socket;

      socket.on('connect', () => {
        socket.emit('register', 'mobile');
      });

      const createOffer = async () => {
        if (pcRef.current) pcRef.current.close();

        const pc = new RTCPeerConnection(ICE_SERVERS);
        pcRef.current = pc;

        // Add tracks
        streamRef.current.getTracks().forEach(t => pc.addTrack(t, streamRef.current));

        pc.onicecandidate = e => {
          if (e.candidate) socket.emit('ice-candidate', e.candidate);
        };

        pc.oniceconnectionstatechange = () => {
          if (pc.iceConnectionState === 'connected') setStatus('streaming');
          else if (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed') setStatus('ready');
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socket.emit('offer', offer);
      };

      // Create offer on connect and when mobile-ready triggers
      socket.on('connect', createOffer);

      socket.on('answer', async (answer) => {
        if (pcRef.current) {
          await pcRef.current.setRemoteDescription(new RTCSessionDescription(answer));
        }
      });

      socket.on('ice-candidate', async (c) => {
        if (pcRef.current) {
          try { await pcRef.current.addIceCandidate(new RTCIceCandidate(c)); } catch(e) { console.warn(e); }
        }
      });

      socket.on('pc-disconnected', () => setStatus('ready'));

      // Initial offer
      createOffer();
    };

    init();
    return () => {
      mounted = false;
      if (socketRef.current) socketRef.current.disconnect();
      if (pcRef.current) pcRef.current.close();
      if (streamRef.current) streamRef.current.getTracks().forEach(t => t.stop());
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Wake Lock ──
  useEffect(() => {
    const requestWakeLock = async () => {
      try {
        if ('wakeLock' in navigator) {
          wakeLockRef.current = await navigator.wakeLock.request('screen');
          setWakeLockActive(true);
          wakeLockRef.current.addEventListener('release', () => setWakeLockActive(false));
        }
      } catch (e) {
        console.warn('Wake Lock failed:', e);
      }
    };
    requestWakeLock();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') requestWakeLock();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      if (wakeLockRef.current) wakeLockRef.current.release();
    };
  }, []);

  // ── Power saving double-tap exit ──
  const handlePowerSavingTap = () => {
    if (!powerSaving) return;
    if (tapTimerRef.current) {
      clearTimeout(tapTimerRef.current);
      tapTimerRef.current = null;
      setPowerSaving(false);
    } else {
      tapTimerRef.current = setTimeout(() => { tapTimerRef.current = null; }, 300);
    }
  };

  // ── Power saving mode ──
  if (powerSaving) {
    return (
      <div className="power-saving-screen" onClick={handlePowerSavingTap} onTouchEnd={handlePowerSavingTap}>
        <div className="power-saving-hint">Double-tap to exit power saving</div>
      </div>
    );
  }

  const statusMap = {
    initializing: { label: 'Starting camera...', color: '#f59e0b' },
    ready: { label: 'Ready — Waiting for PC', color: '#3b82f6' },
    streaming: { label: 'Streaming Live', color: '#10b981' },
  };
  const cur = statusMap[status] || statusMap.ready;

  // Build lens buttons from enumerated cameras
  const lensOrder = ['0.5x', '1x', '2x'];
  const availableLenses = cameras.reduce((acc, cam) => {
    if (!acc.find(c => c.lens === cam.lens)) acc.push(cam);
    return acc;
  }, []);

  return (
    <div className="mobile-app">
      {/* Preview */}
      <div className="mobile-preview">
        <video ref={videoRef} autoPlay playsInline muted className="mobile-video" />
        <div className="mobile-overlay-top">
          <div className="mobile-status">
            <span className="status-dot" style={{ background: cur.color }} />
            <span>{cur.label}</span>
          </div>
          {wakeLockActive && <span className="wake-badge">☀ Wake Lock</span>}
        </div>
      </div>

      {/* Controls */}
      <div className="mobile-controls">
        {error && <div className="mobile-error">{error}</div>}

        {/* Lens Switcher */}
        <div className="lens-switcher">
          {availableLenses.length > 1 ? (
            lensOrder.map(lens => {
              const cam = availableLenses.find(c => c.lens === lens);
              if (!cam) return null;
              return (
                <button
                  key={cam.deviceId}
                  className={`lens-btn ${activeLens === lens ? 'active' : ''}`}
                  onClick={() => switchCamera(cam.deviceId, lens)}
                >
                  {lens}
                </button>
              );
            })
          ) : (
            cameras.map((cam, i) => (
              <button
                key={cam.deviceId}
                className={`lens-btn ${activeCamera === cam.deviceId ? 'active' : ''}`}
                onClick={() => switchCamera(cam.deviceId, cam.lens)}
              >
                {cam.label.length > 20 ? `Cam ${i + 1}` : cam.label}
              </button>
            ))
          )}
        </div>

        {/* Power Saving */}
        <button className="power-saving-btn" onClick={() => setPowerSaving(true)}>
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 2v4m0 12v4M4.93 4.93l2.83 2.83m8.48 8.48l2.83 2.83M2 12h4m12 0h4M4.93 19.07l2.83-2.83m8.48-8.48l2.83-2.83"/></svg>
          <span>Power Saving Mode</span>
        </button>
      </div>
    </div>
  );
}
