import { createElement } from "react";
function Layout({ children }) {
  return createElement(
    "html",
    null,
    createElement("head", null, createElement("title", null, "RSC e2e")),
    createElement(
      "body",
      null,
      createElement("div", { id: "app" }, children),
      createElement("script", { type: "module", src: "/entry.js" })
    )
  );
}
export {
  Layout as default
};
