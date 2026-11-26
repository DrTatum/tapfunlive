import { useEffect, useState } from "react";
import { syncRoute } from "./config";
import { createRoot } from "react-dom/client";
import App from "./App";
import { SessionProvider } from "./wallet";
import { Intro } from "./intro/Intro";
// Latin UI fonts are bundled (a handful of files). The two Japanese fonts come from Google Fonts in
// index.html: bundled, their CJK subsets were 500+ files, too many for a drag-and-drop deploy.
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/inter/latin-800.css";
import "@fontsource/inter/latin-900.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-700.css";
import "./styles.css";

/** The intro plays on every load of the home page (and with ?intro). Deep links to a round or a page skip it. */
function seen() {
  const q = new URLSearchParams(window.location.search);
  if (q.has("intro")) return false;
  return q.has("l") || q.has("view");
}

function Shell() {
  const [intro, setIntro] = useState(!seen());
  if (intro)
    return (
      <Intro
        onDone={() => {
          if (new URLSearchParams(window.location.search).has("intro")) window.history.replaceState(null, "", "/");
          setIntro(false);
        }}
      />
    );
  return <Routed />;
}

/**
 * Same-site links (/?view=…, /?l=…) change the URL with history.pushState and re-render the app in place, so the
 * page never reloads and the music never stops. Links that change the factory, or open a new tab, load normally.
 */
function Routed() {
  const [search, setSearch] = useState(window.location.search);
  useEffect(() => {
    const go = () => { syncRoute(); setSearch(window.location.search); window.scrollTo(0, 0); };
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as HTMLElement).closest?.("a") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname !== "/") return;
      if (url.searchParams.has("factory") || url.searchParams.has("intro")) return;
      e.preventDefault();
      if (url.search !== window.location.search) window.history.pushState(null, "", url.pathname + url.search + url.hash);
      go();
    };
    document.addEventListener("click", onClick);
    window.addEventListener("popstate", go);
    return () => { document.removeEventListener("click", onClick); window.removeEventListener("popstate", go); };
  }, []);
  return <App key={search} />;
}

createRoot(document.getElementById("root")!).render(
  <SessionProvider>
    <Shell />
  </SessionProvider>,
);
