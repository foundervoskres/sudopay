import { useEffect, useState, type ReactNode } from "react";
import { api } from "./api";
import { Cmd, ExtLink, useT } from "./ui";

/** The hosting's address when someone runs this shop for its owner; null on the owner's own server; undefined: not known yet. */
let known: string | null | undefined;

export function useCloud(): string | null | undefined {
  const [url, setUrl] = useState(known);
  useEffect(() => {
    if (known !== undefined) return;
    api.setupNeeded().then(
      (r) => setUrl((known = r.cloud_url ?? null)),
      () => setUrl(null),
    );
  }, []);
  return url;
}

/** The hosting keeps the shop's BNB wallet filled: real BNB only, test coins are the owner's. */
export const useHostPaysBnb = (testnet: boolean): boolean => !!useCloud() && !testnet;

/** What to do on the server: there is none to log in to when the shop is hosted. */
export function OwnServer({ children }: { children: ReactNode }) {
  return useCloud() === null ? <>{children}</> : null;
}

/** "Forgot the password": a command on your own server, a link by email when hosted. */
export function ForgotPassword({ text }: { text: string }) {
  const t = useT();
  const cloud = useCloud();
  return cloud ? (
    <p className="a-hint">
      {t.cloud.forgot} <ExtLink href={`${cloud}/reset`}>{t.cloud.reset}</ExtLink>
    </p>
  ) : (
    <>
      <p className="a-hint">{text}</p>
      <Cmd cmd="docker exec sudopay reset-password" />
    </>
  );
}

/** The page where this shop is paid for. */
export const payUrl = (cloud: string): string => `${cloud}/pay/${window.location.hostname.split(".")[0]}`;

/** By the calendar, so it agrees with the date beside it; the last day is one, not zero. */
export function daysLeft(until: number, now = Date.now()): number {
  const date = (ms: number) => Math.floor(ms / 86_400_000);
  return until <= now ? 0 : Math.max(1, date(until) - date(now));
}

/** A notice the owner can close in this browser: for good, or until `again` ms later. */
export function useClosed(key: string, again = Infinity): [closed: boolean, close: () => void] {
  const id = `sudopay:closed:${key}`;
  const [at, setAt] = useState<number | null>(() => {
    try {
      return Number(localStorage.getItem(id)) || null;
    } catch {
      return null; // private mode
    }
  });
  const close = () => {
    setAt(Date.now());
    try {
      localStorage.setItem(id, String(Date.now()));
    } catch {
      /* closed until the page is reloaded */
    }
  };
  return [at !== null && Date.now() - at < again, close];
}
