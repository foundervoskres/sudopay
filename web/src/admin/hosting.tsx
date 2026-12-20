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
