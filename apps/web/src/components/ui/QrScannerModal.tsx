import React, { useEffect, useRef, useState } from 'react';
import { Camera, QrCode, X } from 'lucide-react';
import {
  getNetworkEnvironmentLabel,
  parseAndValidateScannedRecipient,
  SUPPORTED_NETWORKS,
  type NetworkId,
} from '@wallet/shared';
import { StatusBadge } from './StatusBadge';
import { useWallet } from '../../state/WalletContext';

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue?: string }>>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (options?: { formats?: string[] }) => BarcodeDetectorLike;
  }
}

export function QrScannerModal({
  open,
  networkId,
  onScanSuccess,
  onClose,
}: {
  open: boolean;
  networkId: NetworkId;
  onScanSuccess: (address: string) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [manualInput, setManualInput] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cameraState, setCameraState] = useState<'idle' | 'active' | 'unsupported' | 'denied'>('idle');

  let registerModalDismiss: ((id: string, dismiss: () => void) => () => void) | undefined;
  try {
    registerModalDismiss = useWallet()?.registerModalDismiss;
  } catch {
    registerModalDismiss = undefined;
  }

  useEffect(() => {
    if (!open || !registerModalDismiss) return;
    return registerModalDismiss('send-qr-scanner-modal', onClose);
  }, [open, registerModalDismiss, onClose]);

  useEffect(() => {
    if (!open) return;
    setManualInput('');
    setErrorMsg(null);
    let cancelled = false;
    let timerId: number | null = null;

    const stopStream = () => {
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
        streamRef.current = null;
      }
    };

    const startCamera = async () => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices?.getUserMedia ||
        typeof window === 'undefined' ||
        !window.BarcodeDetector
      ) {
        setCameraState('unsupported');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        });
        if (cancelled) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraState('active');
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        timerId = window.setInterval(async () => {
          if (cancelled || !videoRef.current || videoRef.current.readyState < 2) return;
          try {
            const barcodes = await detector.detect(videoRef.current);
            const rawValue = barcodes.find((b) => typeof b.rawValue === 'string' && b.rawValue.trim())?.rawValue;
            if (!rawValue) return;
            const parsed = parseAndValidateScannedRecipient(networkId, rawValue);
            if (!parsed.valid) {
              setErrorMsg(parsed.reason ?? 'Scanned QR code is not valid for this network.');
              return;
            }
            stopStream();
            onScanSuccess(parsed.address);
          } catch {
            // Keep scanning on transient frame decode error
          }
        }, 400);
      } catch {
        if (!cancelled) setCameraState('denied');
      }
    };

    void startCamera();
    return () => {
      cancelled = true;
      stopStream();
    };
  }, [open, networkId, onScanSuccess]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const net = SUPPORTED_NETWORKS[networkId];
  const envLabel = getNetworkEnvironmentLabel(networkId);

  const handleApplyRaw = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseAndValidateScannedRecipient(networkId, manualInput);
    if (!parsed.valid) {
      setErrorMsg(parsed.reason ?? `Invalid QR payload for ${net.name}.`);
      return;
    }
    setErrorMsg(null);
    onScanSuccess(parsed.address);
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-scanner-title"
      onClick={onClose}
    >
      <div className="modal-card" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            marginBottom: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <QrCode size={18} />
            <h3 id="qr-scanner-title" style={{ margin: 0, fontSize: 17 }}>
              Scan Recipient QR
            </h3>
          </div>
          <button type="button" className="btn btn-sm" aria-label="Close QR scanner" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div
          className="card-subtle"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            marginBottom: 12,
            fontSize: 13,
          }}
        >
          <span>
            Target Network: <strong>{net.name}</strong>
          </span>
          <StatusBadge tone={net.isTestnet ? 'warn' : 'ok'}>{envLabel}</StatusBadge>
        </div>

        {cameraState === 'active' ? (
          <div
            style={{
              borderRadius: 12,
              overflow: 'hidden',
              border: '1px solid var(--border)',
              background: '#0f172a',
              marginBottom: 12,
            }}
          >
            <video
              ref={videoRef}
              playsInline
              muted
              style={{ width: '100%', maxHeight: 240, display: 'block', objectFit: 'cover' }}
            />
          </div>
        ) : (
          <div
            className="card-subtle"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: 12,
              marginBottom: 12,
              fontSize: 12,
              color: 'var(--text-secondary)',
            }}
          >
            <Camera size={16} style={{ flexShrink: 0 }} />
            <span>
              {cameraState === 'denied'
                ? 'Camera permission was declined or no camera is available. Paste a QR payment URI or address below.'
                : 'Live camera QR detection is unavailable in this environment. Paste a QR payment URI or address below.'}
            </span>
          </div>
        )}

        <form onSubmit={handleApplyRaw}>
          <label htmlFor="qr-scanner-manual-input" className="field-label">
            Paste QR Payload or Address
          </label>
          <input
            id="qr-scanner-manual-input"
            type="text"
            className="input mono"
            placeholder="e.g. ethereum:0x...@11155111 or bitcoin:tb1..."
            value={manualInput}
            onChange={(e) => {
              setManualInput(e.target.value);
              setErrorMsg(null);
            }}
          />
          {errorMsg && (
            <div role="alert" style={{ color: 'var(--danger)', fontSize: 12, marginTop: 6 }}>
              {errorMsg}
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 14 }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={!manualInput.trim()}>
              Validate & Use Address
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
