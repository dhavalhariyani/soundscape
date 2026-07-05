import "./styles.css";
import { mountControls } from "./ui/controls";
import { mountDebugHarness } from "./ui/debugHarness";

const app = document.querySelector<HTMLDivElement>("#app")!;

if (new URLSearchParams(location.search).get("debug") === "1") {
  mountDebugHarness(app);
} else {
  mountControls(app);
}
