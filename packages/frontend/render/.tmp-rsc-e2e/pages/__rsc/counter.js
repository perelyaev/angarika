import { createClientModuleProxy } from "react-server-dom-webpack/server";
const moduleProxy = createClientModuleProxy("counter");
var counter_default = moduleProxy.default;
export {
  counter_default as default
};
