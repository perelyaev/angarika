import { createElement } from "react";
import * as ClientSsr from "./__client/counter.js";
const moduleId = "counter";
function serialize(value) {
  if (value === null || typeof value !== "object") {
    if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") {
      throw new TypeError("\u041F\u0440\u043E\u043F\u0441\u044B \u043A\u043B\u0438\u0435\u043D\u0442\u0441\u043A\u043E\u0433\u043E \u043A\u043E\u043C\u043F\u043E\u043D\u0435\u043D\u0442\u0430: " + typeof value + " \u043D\u0435 \u0441\u0435\u0440\u0438\u0430\u043B\u0438\u0437\u0443\u0435\u0442\u0441\u044F");
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(serialize);
  if (value.__angarika === "action" && typeof value.name === "string") return { __angarika: "action", name: value.name };
  if (value instanceof Date) return { __angarika: "date", value: value.toISOString() };
  if (value.$$typeof === /* @__PURE__ */ Symbol.for("react.element") || value.$$typeof === /* @__PURE__ */ Symbol.for("react.transitional.element")) {
    if (typeof value.type !== "string") {
      throw new TypeError("\u041F\u0440\u043E\u043F\u0441\u044B \u043A\u043B\u0438\u0435\u043D\u0442\u0441\u043A\u043E\u0433\u043E \u043A\u043E\u043C\u043F\u043E\u043D\u0435\u043D\u0442\u0430: children-\u043A\u043E\u043C\u043F\u043E\u043D\u0435\u043D\u0442 \u0442\u0440\u0435\u0431\u0443\u0435\u0442 Flight");
    }
    const props = {};
    const raw = value.props || {};
    for (const key of Object.keys(raw)) {
      if (key === "children") continue;
      props[key] = serialize(raw[key]);
    }
    const rawChildren = raw.children === void 0 ? [] : Array.isArray(raw.children) ? raw.children : [raw.children];
    return { __angarika: "element", type: value.type, key: value.key ?? null, props, children: rawChildren.map(serialize) };
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError("\u041F\u0440\u043E\u043F\u0441\u044B \u043A\u043B\u0438\u0435\u043D\u0442\u0441\u043A\u043E\u0433\u043E \u043A\u043E\u043C\u043F\u043E\u043D\u0435\u043D\u0442\u0430: \u043D\u0435\u0441\u0435\u0440\u0438\u0430\u043B\u0438\u0437\u0443\u0435\u043C\u044B\u0439 \u043E\u0431\u044A\u0435\u043A\u0442");
  }
  const result = {};
  for (const key of Object.keys(value)) result[key] = serialize(value[key]);
  return result;
}
function placeholderElement(props, exportName, children) {
  const serialized = JSON.stringify(serialize(props));
  const attributes = {
    "data-client-module": moduleId,
    "data-client-props": serialized,
    suppressHydrationWarning: true
  };
  if (exportName !== void 0) attributes["data-client-export"] = exportName;
  attributes["data-client-hydrate"] = "1";
  return createElement("div", attributes, children);
}
function ClientModuleProxy(props) {
  return placeholderElement(props, void 0, createElement(ClientSsr.default, props));
}
export {
  ClientModuleProxy as default
};
