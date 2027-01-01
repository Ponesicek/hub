import { useEffect, useRef, useState } from "react";

/** How long the frame may take before the page is shown without it. */
const PATIENCE_MS = 4000;
/** For how long a browser counts something you pressed as your wish to open a window. */
const PRESS_MS = 5000;
const look = "min-h-[70vh] w-full flex-1 rounded-lg border";

/**
 * An HTML document, as its author made it. An agent may have written it, or copied it from
 * somewhere, so it's in a site of its own: its scripts run, but they can't reach the hub, load
 * anything or send anything. `page.html` is the frame it's written into.
 */
export const HtmlPage = ({ title, html }: { readonly title: string; readonly html: string }) => {
  const frame = useRef<HTMLIFrameElement>(null);
  const [isReady, setIsReady] = useState(false);
  const [isLate, setIsLate] = useState(false);

  // Opening the document was a press in the hub as well.
  const pressedHubAt = useRef(0);
  useEffect(() => {
    const press = () => void (pressedHubAt.current = performance.now());
    press();
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("keydown", press, true);
    return () => {
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("keydown", press, true);
    };
  }, []);

  useEffect(() => {
    const listen = ({ source, data }: MessageEvent<unknown>) => {
      const from = frame.current?.contentWindow;
      if (from == null || source !== from) return;
      if (data === "ready") {
        setIsReady(true);
        from.postMessage(html, "*");
      } else if (data === "leave") {
        // The hub's keys don't work while the page has the keyboard.
        if (document.activeElement === frame.current) frame.current?.blur();
      } else if (typeof data === "object" && data !== null && "open" in data && typeof data.open === "string") {
        // The page can say this at any time. It counts just after you pressed something, and that has to
        // have been in the page: browsers don't tell, but then it has the focus, or the hub heard no press.
        const wasInPage = document.activeElement === frame.current || performance.now() - pressedHubAt.current > PRESS_MS;
        if (!navigator.userActivation.isActive || !wasInPage || !URL.canParse(data.open)) return;
        const { protocol, origin } = new URL(data.open);
        if (/^(https?|mailto):$/.test(protocol) && origin !== window.location.origin) window.open(data.open, "_blank", "noopener,noreferrer");
      }
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [html]);

  useEffect(() => {
    if (isReady) return undefined;
    const timer = setTimeout(() => setIsLate(true), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [isReady]);

  // Without a connection there's no frame, and the hub's own rules allow no scripts.
  if (isLate && !isReady) {
    return (
      <>
        <p role="status" className="mb-2 text-fg-3">Your hub can’t be reached, so this is the page without its scripts.</p>
        <iframe title={title} srcDoc={html} sandbox="" className={look} />
      </>
    );
  }
  return <iframe ref={frame} title={title} src="/page.html" sandbox="allow-scripts" referrerPolicy="no-referrer" className={look} />;
};
