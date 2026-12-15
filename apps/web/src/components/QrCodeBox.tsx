import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';

export function QrCodeBox({ value, size = 180 }: { value: string; size?: number }) {
  const [dataUrl, setDataUrl] = useState<string>('');

  useEffect(() => {
    let active = true;
    const trimmed = value.trim();
    if (!trimmed) {
      setDataUrl('');
      return () => {
        active = false;
      };
    }

    QRCode.toDataURL(trimmed, { width: size, margin: 2 })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setDataUrl('');
      });

    return () => {
      active = false;
    };
  }, [value, size]);

  if (!dataUrl) return null;
  return (
    <img
      src={dataUrl}
      alt="Wallet QR Code"
      width={size}
      height={size}
      style={{ borderRadius: 12, background: '#fff', padding: 8 }}
    />
  );
}
