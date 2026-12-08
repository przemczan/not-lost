import { Input, Select } from "@notlost/design-system";

/** The units a size is typed in, in bytes, as `formatSize` counts them. */
export const SIZE_UNITS = { GB: 1e9, TB: 1e12 } as const;
export type SizeUnit = keyof typeof SIZE_UNITS;

/** A size as typed: the amount as text and its unit. */
export interface SizeAmount {
  readonly amount: string;
  readonly unit: SizeUnit;
}

/** A size in bytes as the size input shows it: in TB from 1 TB, else in GB, to 3 decimals. */
export function sizeAmountOf(bytes: number): SizeAmount {
  const unit: SizeUnit = bytes >= SIZE_UNITS.TB ? "TB" : "GB";
  return { amount: String(Number((bytes / SIZE_UNITS[unit]).toFixed(3))), unit };
}

/** The bytes typed, unrounded, or null when the amount isn't a number above 0. */
export function bytesTyped(size: SizeAmount): number | null {
  const text = size.amount.trim();
  const amount = Number(text);
  if (text === "" || !Number.isFinite(amount) || amount <= 0) return null;
  return amount * SIZE_UNITS[size.unit];
}

export interface SizeInputProps {
  /** What the size is, for the unit's name: "Quota" names the unit "Quota unit". */
  readonly label: string;
  readonly value: SizeAmount;
  readonly onChange: (value: SizeAmount) => void;
  readonly disabled?: boolean;
  /** The amount's name and its hint or error, as the field around it gives them. */
  readonly "aria-labelledby"?: string;
  readonly "aria-describedby"?: string;
  readonly "aria-invalid"?: true;
}

/** A size: an amount beside a GB or TB Select (the design system has no size input with units). */
export function SizeInput({ label, value, onChange, disabled = false, ...aria }: SizeInputProps) {
  return (
    <div className="flex items-center gap-2">
      <Input
        {...aria}
        className="w-28"
        inputMode="decimal"
        autoComplete="off"
        value={value.amount}
        disabled={disabled}
        onChange={(event) => onChange({ ...value, amount: event.target.value })}
      />
      <Select
        aria-label={`${label} unit`}
        className="w-20"
        options={Object.keys(SIZE_UNITS)}
        value={value.unit}
        disabled={disabled}
        onChange={(unit) => onChange({ ...value, unit: unit === "TB" ? "TB" : "GB" })}
      />
    </div>
  );
}
