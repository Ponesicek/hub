import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { desktop } from "./desktop.ts";
import { OtherHub } from "./features/OtherHub.tsx";
import { SignIn, takeKeyFromLink } from "./features/SignIn.tsx";
import { hub, useSnapshot } from "./hub.ts";
import "./index.css";
import { router } from "./router.tsx";

const App = () => {
  const { connection } = useSnapshot();
  if (connection === "other-hub") return <OtherHub />;
  return connection === "signed-out" ? <SignIn /> : <RouterProvider router={router} />;
};

const key = takeKeyFromLink();
if (key !== undefined) await hub.signIn(key);
await hub.start();

const element = document.querySelector("#root");
if (element !== null) {
  createRoot(element).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

// The desktop app has its own server and needs no offline copy of the page.
if (import.meta.env.PROD && desktop === undefined && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => undefined);
}
