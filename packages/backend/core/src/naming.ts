/**
 * Единая конвенция имён: `operationId` в OpenAPI и имя инструмента MCP.
 *
 * Один источник — иначе спека и MCP-инструменты разъедутся в именах,
 * а это то, что пользователь видит в Swagger UI и в списке tools.
 */
export function operationIdOf(method: string, path: string): string {
  const suffix = path.replace(/[^a-zA-Z0-9]+/gu, '_').replace(/^_+|_+$/gu, '');

  return `${method.toLowerCase()}_${suffix}`;
}
