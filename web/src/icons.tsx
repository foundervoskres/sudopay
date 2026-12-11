const base = { fill: "none", stroke: "currentColor", "aria-hidden": true } as const;

export const CopyIcon = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" strokeWidth={2} {...base}>
    <rect x="8" y="8" width="12" height="12" rx="2" />
    <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
  </svg>
);

export const CheckIcon = ({ size = 14, width = 2.4 }: { size?: number; width?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" {...base}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

export const ClockIcon = () => (
  <svg width={12} height={12} viewBox="0 0 24 24" strokeWidth={2.2} {...base}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </svg>
);

export const ChevronRight = () => (
  <svg className="chev" width={16} height={16} viewBox="0 0 24 24" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" {...base}>
    <path d="M9 6l6 6-6 6" />
  </svg>
);

export const ChevronDown = () => (
  <svg className="chev-down" width={16} height={16} viewBox="0 0 24 24" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" {...base}>
    <path d="M6 9l6 6 6-6" />
  </svg>
);

export const WarnIcon = () => (
  <svg width={14} height={14} viewBox="0 0 24 24" strokeWidth={2.2} {...base} className="warn-ic">
    <path d="M12 3 2 20h20L12 3z" />
    <path d="M12 10v4M12 17h.01" />
  </svg>
);

export const QrIcon = () => (
  <svg width={16} height={16} viewBox="0 0 24 24" strokeWidth={2} {...base}>
    <rect x="3" y="3" width="7" height="7" rx="1" />
    <rect x="14" y="3" width="7" height="7" rx="1" />
    <rect x="3" y="14" width="7" height="7" rx="1" />
    <path d="M14 14h3v3h-3zM20 20h1M17 20h1M20 17h1" />
  </svg>
);

export const ExternalIcon = () => (
  <svg width={12} height={12} viewBox="0 0 24 24" strokeWidth={2} {...base}>
    <path d="M7 17 17 7M9 7h8v8" />
  </svg>
);

export const PaidIcon = () => (
  <svg width={20} height={20} viewBox="0 0 24 24" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" {...base} className="paid-ic">
    <path d="M4.5 12.5l5 5L19.5 7" />
  </svg>
);
