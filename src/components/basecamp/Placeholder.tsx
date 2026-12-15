import type { ReactNode } from "react";

export function Placeholder({ name }: { name: string }) {
  return <span className="text-sandstone">[PLACEHOLDER: {name}]</span>;
}

export function FieldList({ rows }: { rows: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="mt-6 grid gap-4">
      {rows.map((row) => (
        <div key={row.label} className="grid gap-1 border-b border-fossil/10 pb-4 sm:grid-cols-[14rem_1fr] sm:gap-6">
          <dt className="text-[0.72rem] tracking-[0.18em] text-sandstone uppercase">{row.label}</dt>
          <dd className="text-fossil/85">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}
