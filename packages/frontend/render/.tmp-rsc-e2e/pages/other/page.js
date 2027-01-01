import { createElement } from "react";
import Counter from "../counter.js";
function Page() {
  return createElement(
    "main",
    null,
    createElement("h1", null, "other"),
    createElement(Counter, null)
  );
}
export {
  Page as default
};
