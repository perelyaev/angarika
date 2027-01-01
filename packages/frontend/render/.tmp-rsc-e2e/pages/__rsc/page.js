import { createElement } from "react";
function Page() {
  return createElement(
    "main",
    null,
    createElement("h1", null, "home"),
    createElement("a", { href: "/other" }, "go")
  );
}
export {
  Page as default
};
