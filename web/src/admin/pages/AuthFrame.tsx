import { useState, type ReactNode } from "react";
import { getTheme, setTheme, type Theme } from "../theme";
import { Logo } from "../../Logo";
import { Segmented, useI18n } from "../ui";

/** Login and setup: a centered column with language and theme in the corner. */
export function AuthFrame({ children, top, size }: { children: ReactNode; top?: ReactNode; size?: "wide" | "demo" }) {
  const { t, lang, setLang } = useI18n();
  const [theme, setThemeState] = useState<Theme>(getTheme);
  return (
    <div className="a-auth">
      <header className="a-auth-top">
        <div className="a-auth-brand">
          <Logo size={18} />
          {top}
        </div>
        <div className="a-row a-gap-sm">
          <Segmented
            label={t.langLabel}
            value={lang}
            onChange={setLang}
            options={[
              { value: "ru", label: "RU" },
              { value: "en", label: "EN" },
            ]}
          />
          <Segmented
            label={t.theme.label}
            value={theme}
            onChange={(v) => {
              setTheme(v);
              setThemeState(v);
            }}
            options={[
              { value: "system", label: t.theme.systemShort },
              { value: "light", label: t.theme.light },
              { value: "dark", label: t.theme.dark },
            ]}
          />
        </div>
      </header>
      <main className={`a-auth-main${size ? ` is-${size}` : ""}`}>{children}</main>
    </div>
  );
}
