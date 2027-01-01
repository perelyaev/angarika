"use client";
import {
  __toESM,
  require_react
} from "../chunk-GCPYIBVJ.js";

// app/counter.tsx
var import_react = __toESM(require_react(), 1);
function Counter() {
  const [n, setN] = (0, import_react.useState)(2);
  return (0, import_react.createElement)("button", { onClick: () => setN(n + 1) }, "counter:" + String(n));
}
export {
  Counter as default
};
