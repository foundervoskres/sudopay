// Line icons for the admin menu: 18px, 1.8 stroke, currentColor.

const p = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

export const IcOverview = () => (
  <svg {...p}>
    <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
    <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
    <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
    <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
  </svg>
);
export const IcInvoices = () => (
  <svg {...p}>
    <path d="M6 3.5h9l3.5 3.5v13.5H6z" />
    <path d="M9 11h6M9 15h6M9 7h3" />
  </svg>
);
export const IcTopups = () => (
  <svg {...p}>
    <rect x="3.5" y="6" width="17" height="12.5" rx="2" />
    <path d="M3.5 10h17M15.5 14.5h2" />
  </svg>
);
export const IcWallet = () => (
  <svg {...p}>
    <path d="M18 7.5V5.8a1.5 1.5 0 0 0-1.8-1.5L5 6.4" />
    <path d="M3.5 7.5h15a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
    <path d="M16 13.7h1" />
  </svg>
);
export const IcGas = () => (
  <svg {...p}>
    <path d="M5 20.5V5a1.5 1.5 0 0 1 1.5-1.5h6A1.5 1.5 0 0 1 14 5v15.5M3.5 20.5h12M5 11h9" />
    <path d="M14 13h1.8a1.5 1.5 0 0 1 1.5 1.5v2a1.6 1.6 0 0 0 3.2 0V9.3L17 6" />
  </svg>
);
export const IcCode = () => (
  <svg {...p}>
    <path d="M8.5 7.5 4 12l4.5 4.5M15.5 7.5 20 12l-4.5 4.5" />
  </svg>
);
export const IcServer = () => (
  <svg {...p}>
    <rect x="3.5" y="4" width="17" height="7" rx="2" />
    <rect x="3.5" y="13" width="17" height="7" rx="2" />
    <path d="M7.5 7.5h.01M7.5 16.5h.01" />
  </svg>
);
export const IcHealth = () => (
  <svg {...p}>
    <path d="M3 12h4l2.5-6 5 12 2.5-6h4" />
  </svg>
);
export const IcSettings = () => (
  <svg {...p}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </svg>
);
/** A calendar page: paid until a date. */
export const IcSubscription = () => (
  <svg {...p}>
    <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
    <path d="M3.5 10h17M8 2.8V6.5M16 2.8V6.5M9 15l2 2 4-4" />
  </svg>
);
export const IcPlus = () => (
  <svg {...p}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);
export const IcAuto = () => (
  <svg {...p}>
    <rect x="3" y="4" width="18" height="12" rx="2" />
    <path d="M8 20h8M12 16v4" />
  </svg>
);
export const IcSun = () => (
  <svg {...p}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 3v1.5M12 19.5V21M3 12h1.5M19.5 12H21M5.6 5.6l1.1 1.1M17.3 17.3l1.1 1.1M5.6 18.4l1.1-1.1M17.3 6.7l1.1-1.1" />
  </svg>
);
export const IcMoon = () => (
  <svg {...p}>
    <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" />
  </svg>
);
export const IcMore = () => (
  <svg {...p}>
    <circle cx="6" cy="12" r="1.2" />
    <circle cx="12" cy="12" r="1.2" />
    <circle cx="18" cy="12" r="1.2" />
  </svg>
);
export const IcWarn = () => (
  <svg {...p} width={16} height={16} strokeWidth={2}>
    <path d="M12 3.5 2.5 20h19L12 3.5z" />
    <path d="M12 10v4.5M12 17.2h.01" />
  </svg>
);
export const IcCheck = () => (
  <svg {...p} width={14} height={14} strokeWidth={2.6}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);
export const IcFile = () => (
  <svg {...p} width={20} height={20} strokeWidth={1.7}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
  </svg>
);
export const IcLock = ({ size = 13 }: { size?: number }) => (
  <svg {...p} width={size} height={size} strokeWidth={2}>
    <rect x="5" y="11" width="14" height="10" rx="2.5" />
    <path d="M8 11V7.5a4 4 0 0 1 8 0V11" />
  </svg>
);
export const IcLogout = () => (
  <svg {...p} width={15} height={15} strokeWidth={2}>
    <path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4" />
    <path d="M15 8l4 4-4 4M19 12H9" />
  </svg>
);
export const IcChevron = () => (
  <svg {...p} width={16} height={16} strokeWidth={2}>
    <path d="M9 6l6 6-6 6" />
  </svg>
);
export const IcBack = () => (
  <svg {...p} width={16} height={16} strokeWidth={2}>
    <path d="M15 6l-6 6 6 6" />
  </svg>
);
