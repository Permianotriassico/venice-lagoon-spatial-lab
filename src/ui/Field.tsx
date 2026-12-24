import { useEffect, useState } from 'react';

interface FieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  digits?: number;
  onChange: (v: number) => void;
}

/** 滑杆 + 可直接键入的数字框 */
export function Field({ label, value, min, max, step, unit = '', digits = 2, onChange }: FieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => setDraft(null), [value]);
  const commit = () => {
    const v = Number(draft);
    if (draft !== null && draft.trim() !== '' && Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
    setDraft(null);
  };
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="field-num">
        <input
          type="text"
          inputMode="decimal"
          aria-label={`${label} 数值`}
          value={draft ?? value.toFixed(digits)}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') setDraft(null);
          }}
        />
        <i>{unit}</i>
      </span>
    </div>
  );
}
