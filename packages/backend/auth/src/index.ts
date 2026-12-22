export { createJwtAuth, type JwtAuthOptions } from './auth.js';
// eslint-disable-next-line @typescript-eslint/no-deprecated -- совместимый алиас 2.x
export { jwtAuth } from './auth.js';
export { decodeBase64Url, encodeBase64Url } from './encoding.js';
export { signJwt, verifyJwt, type JwtSignOptions, type JwtVerifyOptions } from './jwt.js';
