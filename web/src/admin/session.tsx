import { createContext, useContext } from "react";
import type { Networks, Overview } from "./api";

/** What every admin page may need: 2FA on/off, testnet, explorers, a way to refresh the banners. */
export interface Session {
  username: string;
  overview: Overview | null;
  networks: Networks | null;
  shopName: string | null;
  twoFa: boolean;
  testnet: boolean;
  /** Reloads the overview (banners, menu badge, checklist) and networks. */
  refresh: () => void;
  /** Opens the "New invoice" window. */
  /** Opens "New invoice"; `reusable` picks "paid many times" right away. */
  createInvoice: (reusable?: boolean) => void;
}

export const SessionContext = createContext<Session | null>(null);
export const useSession = (): Session => useContext(SessionContext)!;
