import React, { useEffect } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useWallet } from '../../state/WalletContext';

export function ConfirmationDialog({
  open,
  title,
  description,
  details,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  details?: Array<{ label: string; value: string }>;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  let registerModalDismiss: ((id: string, dismiss: () => void) => () => void) | undefined;
  try {
    registerModalDismiss = useWallet()?.registerModalDismiss;
  } catch {
    registerModalDismiss = undefined;
  }

  useEffect(() => {
    if (!open || !registerModalDismiss || busy) return;
    return registerModalDismiss(`confirm-dialog:${title}`, onCancel);
  }, [open, registerModalDismiss, busy, title, onCancel]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="elix-confirm-title"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          <div
            style={{
              width: 36,
              height: 36,
              borderRadius: 10,
              background: tone === 'danger' ? 'var(--danger-soft)' : 'var(--warning-soft)',
              color: tone === 'danger' ? 'var(--danger)' : 'var(--warning)',
              display: 'grid',
              placeItems: 'center',
              flexShrink: 0,
            }}
          >
            <ShieldAlert size={18} />
          </div>
          <h3 id="elix-confirm-title" style={{ margin: 0, fontSize: 17 }}>
            {title}
          </h3>
        </div>

        <p style={{ margin: '0 0 14px', fontSize: 14, color: 'var(--text-secondary)' }}>
          {description}
        </p>

        {details && details.length > 0 && (
          <div className="card-subtle" style={{ marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {details.map((d) => (
              <div
                key={d.label}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 10,
                  fontSize: 13,
                  flexWrap: 'wrap',
                }}
              >
                <span style={{ color: 'var(--text-muted)' }}>{d.label}</span>
                <span className="mono" style={{ fontWeight: 600, wordBreak: 'break-all', textAlign: 'right' }}>
                  {d.value}
                </span>
              </div>
            ))}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}`}
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
