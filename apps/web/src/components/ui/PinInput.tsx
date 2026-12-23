import React, { useEffect, useRef, useState } from 'react';

export const PIN_MIN_LENGTH = 6;
export const PIN_MAX_LENGTH = 12;

export function sanitizePinInput(
  raw: string,
  maxLength = PIN_MAX_LENGTH
): {
  pin: string;
  truncatedOverMax: boolean;
  hadNonNumeric: boolean;
} {
  const hadNonNumeric = /[^0-9]/.test(raw);
  const digitsOnly = raw.replace(/\D/g, '');
  const truncatedOverMax = digitsOnly.length > maxLength;
  return {
    pin: digitsOnly.slice(0, maxLength),
    truncatedOverMax,
    hadNonNumeric,
  };
}

export function applyPinPaste(rawPaste: string, maxLength = PIN_MAX_LENGTH): string {
  return sanitizePinInput(rawPaste, maxLength).pin;
}

export function validatePinInput(pin: string): { valid: boolean; message?: string } {
  if (!pin) {
    return { valid: false, message: 'Enter a 6 to 12 digit numeric PIN.' };
  }
  if (!/^\d+$/.test(pin)) {
    return { valid: false, message: 'Wallet PIN must contain numeric digits (0–9) only.' };
  }
  if (pin.length < PIN_MIN_LENGTH) {
    return {
      valid: false,
      message: `Enter at least ${PIN_MIN_LENGTH} digits (${pin.length}/${PIN_MIN_LENGTH} minimum).`,
    };
  }
  if (pin.length > PIN_MAX_LENGTH) {
    return {
      valid: false,
      message: `PIN cannot exceed ${PIN_MAX_LENGTH} digits.`,
    };
  }
  return { valid: true };
}

export function PinInput({
  id = 'wallet-pin',
  label,
  value,
  onChange,
  onSubmit,
  disabled = false,
  error = false,
  autoFocus = false,
  placeholder = 'Enter 6–12 digit numeric PIN',
}: {
  id?: string;
  label?: string;
  value: string;
  onChange: (next: string) => void;
  onSubmit?: () => void;
  disabled?: boolean;
  error?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [inputNotice, setInputNotice] = useState<string | null>(null);
  const cleanDigits = value.replace(/\D/g, '').slice(0, PIN_MAX_LENGTH);

  useEffect(() => {
    if (autoFocus && !disabled) {
      inputRef.current?.focus();
    }
  }, [autoFocus, disabled]);

  const handleRawUpdate = (raw: string) => {
    const parsed = sanitizePinInput(raw, PIN_MAX_LENGTH);
    if (parsed.truncatedOverMax) {
      setInputNotice(`Maximum PIN length is ${PIN_MAX_LENGTH} digits.`);
    } else if (parsed.hadNonNumeric) {
      setInputNotice('Use numeric digits (0–9) only.');
    } else {
      setInputNotice(null);
    }
    onChange(parsed.pin);
  };

  const tooShortNotice =
    cleanDigits.length > 0 && cleanDigits.length < PIN_MIN_LENGTH
      ? `Enter at least ${PIN_MIN_LENGTH} digits (${cleanDigits.length}/${PIN_MIN_LENGTH} minimum).`
      : null;

  const feedback = inputNotice ?? tooShortNotice;

  return (
    <div className="field-group">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        {label && (
          <label className="field-label" htmlFor={id}>
            {label}
          </label>
        )}
        <span
          className="mono"
          aria-live="polite"
          style={{ fontSize: 12, color: cleanDigits.length >= PIN_MIN_LENGTH ? 'var(--accent)' : 'var(--text-muted)' }}
        >
          {cleanDigits.length} / 6–12 digits
        </span>
      </div>

      <input
        id={id}
        ref={inputRef}
        className={`input mono pin-entry-input ${error ? 'pin-entry-error' : ''}`}
        type="password"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="off"
        placeholder={placeholder}
        aria-label={label ?? '6 to 12 digit wallet PIN'}
        aria-invalid={error || Boolean(feedback) || undefined}
        disabled={disabled}
        value={cleanDigits}
        onChange={(e) => handleRawUpdate(e.target.value)}
        onPaste={(e) => {
          e.preventDefault();
          const pasted = e.clipboardData.getData('text');
          handleRawUpdate(pasted);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && onSubmit && cleanDigits.length >= PIN_MIN_LENGTH) {
            e.preventDefault();
            onSubmit();
          }
        }}
      />

      <div className="pin-dots" aria-hidden="true">
        {Array.from({ length: PIN_MAX_LENGTH }, (_, idx) => {
          const filled = idx < cleanDigits.length;
          const isRequiredSlot = idx < PIN_MIN_LENGTH;
          return (
            <span
              key={idx}
              className={`pin-dot ${filled ? 'filled' : ''} ${isRequiredSlot ? 'required' : 'optional'}`}
            />
          );
        })}
      </div>

      {feedback && (
        <div
          className="field-hint"
          role="status"
          style={{ color: inputNotice ? 'var(--danger)' : 'var(--warning)' }}
        >
          {feedback}
        </div>
      )}
    </div>
  );
}
