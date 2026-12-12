import { useMemo } from "react";
import { create } from "qrcode";
import { NetIcon } from "./NetIcon";

/**
 * The QR holds only the address: exchanges don't read QR codes with an amount.
 * Dark modules on a white plate in both themes, with a quiet zone; level H leaves room for the coin chip.
 */
export function Qr({ value, network, size, label }: { value: string; network: string; size: number; label: string }) {
  const { path, n } = useMemo(() => {
    const qr = create(value, { errorCorrectionLevel: "H" });
    const n = qr.modules.size;
    let d = "";
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) if (qr.modules.get(y, x)) d += `M${x} ${y}h1v1h-1z`;
    }
    return { path: d, n };
  }, [value]);
  return (
    <div className="qr" style={{ width: size + 24, height: size + 24 }}>
      <svg viewBox={`0 0 ${n} ${n}`} width={size} height={size} role="img" aria-label={label} shapeRendering="crispEdges">
        <path d={path} fill="#0E1116" />
      </svg>
      <span className="qr-chip" aria-hidden="true">
        <NetIcon id={network} />
      </span>
    </div>
  );
}
