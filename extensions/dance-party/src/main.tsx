import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import { DanceParty } from "./DanceParty.tsx"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DanceParty />
  </StrictMode>,
)
