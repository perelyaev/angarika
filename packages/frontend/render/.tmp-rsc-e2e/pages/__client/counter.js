"use client";

// app/counter.tsx
import { createElement, useState } from "react";
function Counter() {
  const [n, setN] = useState(2);
  return createElement("button", { onClick: () => setN(n + 1) }, "counter:" + String(n));
}
export {
  Counter as default
};
