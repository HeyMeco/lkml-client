import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { desktop, mac } from "./lib.ts";
import "./styles.css";

if (desktop) document.documentElement.dataset.desktop = mac ? "mac" : "other";
createRoot(document.getElementById("root")!).render(<App />);
