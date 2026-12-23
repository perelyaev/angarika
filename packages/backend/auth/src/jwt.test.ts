import { describe, expect, it } from 'vitest';
import { encodeBase64Url } from './encoding.js';
import { nodeCrypto } from '@angarika/node';
import { createJwtAuth } from './auth.js';
import { signJwt, verifyJwt } from './jwt.js';

const encoder = new TextEncoder();
const key = encoder.encode('0123456789abcdef0123456789abcdef');
const otherKey = encoder.encode('fedcba9876543210fedcba9876543210');
const now = 1_700_000_000_000;

function segment(value: unknown): string {
  return encodeBase64Url(encoder.encode(JSON.stringify(value)));
}

/** Токен с произвольным header/payload — для негативных сценариев. */
function forge(header: unknown, payload: unknown, signingKey: Uint8Array = key): string {
  const head = segment(header);
  const body = segment(payload);
  const signature = nodeCrypto.sign(encoder.encode(`${head}.${body}`), signingKey);
  return `${head}.${body}.${encodeBase64Url(signature)}`;
}

const basePayload = { sub: 'user-1', roles: ['admin'], exp: Math.floor(now / 1000) + 60 };

describe('JWT HS256', () => {
  it('sign → verify возвращает Principal', () => {
    const token = signJwt({ id: 'user-1', roles: ['admin'] }, key, nodeCrypto, {
      expiresInSeconds: 60,
      now,
    });

    expect(verifyJwt(token, key, nodeCrypto, { now })).toEqual({
      id: 'user-1',
      roles: ['admin'],
    });
  });

  it('principal без ролей', () => {
    const token = signJwt({ id: 'user-2' }, key, nodeCrypto, { expiresInSeconds: 60, now });

    expect(verifyJwt(token, key, nodeCrypto, { now })).toEqual({ id: 'user-2' });
  });

  it('alg: none — отказ до проверки подписи', () => {
    const token = forge({ alg: 'none', typ: 'JWT' }, basePayload);

    expect(verifyJwt(token, key, nodeCrypto, { now })).toBeNull();
  });

  it('подмена alg на HS512 — отказ', () => {
    const token = forge({ alg: 'HS512', typ: 'JWT' }, basePayload);

    expect(verifyJwt(token, key, nodeCrypto, { now })).toBeNull();
  });

  it('alg чувствителен к регистру: hs256 — отказ', () => {
    const token = forge({ alg: 'hs256', typ: 'JWT' }, basePayload);

    expect(verifyJwt(token, key, nodeCrypto, { now })).toBeNull();
  });

  it('exp строкой не проходит: NumericDate — число', () => {
    const token = forge(
      { alg: 'HS256', typ: 'JWT' },
      { ...basePayload, exp: String(Math.floor(now / 1000) + 60) },
    );

    expect(verifyJwt(token, key, nodeCrypto, { now })).toBeNull();
  });

  it('отсутствующий sub — null, без частично заполненного principal', () => {
    const token = forge({ alg: 'HS256', typ: 'JWT' }, { exp: Math.floor(now / 1000) + 60 });

    expect(verifyJwt(token, key, nodeCrypto, { now })).toBeNull();
  });

  it('битая подпись — null', () => {
    const token = forge({ alg: 'HS256', typ: 'JWT' }, basePayload);
    const broken = `${token.slice(0, -2)}AA`;

    expect(verifyJwt(broken, key, nodeCrypto, { now })).toBeNull();
  });

  it('подпись чужим ключом — null', () => {
    const token = forge({ alg: 'HS256', typ: 'JWT' }, basePayload, otherKey);

    expect(verifyJwt(token, key, nodeCrypto, { now })).toBeNull();
  });

  it('истёкший exp — null', () => {
    const token = forge(
      { alg: 'HS256', typ: 'JWT' },
      { ...basePayload, exp: Math.floor(now / 1000) - 1 },
    );

    expect(verifyJwt(token, key, nodeCrypto, { now })).toBeNull();
  });

  it('exp = Number.MAX_VALUE — null: конечное число не должно «никогда не истекать»', () => {
    const token = forge({ alg: 'HS256', typ: 'JWT' }, { ...basePayload, exp: Number.MAX_VALUE });

    expect(verifyJwt(token, key, nodeCrypto, { now })).toBeNull();
  });

  it('просроченный токен с битой подписью — null по обоим основаниям', () => {
    const token = forge(
      { alg: 'HS256', typ: 'JWT' },
      { ...basePayload, exp: Math.floor(now / 1000) - 1 },
      otherKey,
    );

    expect(verifyJwt(token, key, nodeCrypto, { now })).toBeNull();
  });

  it('без exp — null: бессрочных токенов не принимаем', () => {
    const token = forge({ alg: 'HS256', typ: 'JWT' }, { sub: 'user-1' });

    expect(verifyJwt(token, key, nodeCrypto, { now })).toBeNull();
  });

  it('роли не массив — null', () => {
    const token = forge({ alg: 'HS256', typ: 'JWT' }, { ...basePayload, roles: 'admin' });

    expect(verifyJwt(token, key, nodeCrypto, { now })).toBeNull();
  });

  it('смешанные роли ["admin", 42] — null, без частичного принятия', () => {
    const token = forge({ alg: 'HS256', typ: 'JWT' }, { ...basePayload, roles: ['admin', 42] });

    expect(verifyJwt(token, key, nodeCrypto, { now })).toBeNull();
  });

  it('битый JSON в payload при валидной подписи — null', () => {
    const head = segment({ alg: 'HS256', typ: 'JWT' });
    const body = encodeBase64Url(encoder.encode('not-json'));
    const signature = nodeCrypto.sign(encoder.encode(`${head}.${body}`), key);
    const token = `${head}.${body}.${encodeBase64Url(signature)}`;

    expect(verifyJwt(token, key, nodeCrypto, { now })).toBeNull();
  });

  it('битый UTF-8 в payload — null, без нормализации', () => {
    const head = segment({ alg: 'HS256', typ: 'JWT' });
    const body = encodeBase64Url(new Uint8Array([0xff, 0xfe, 0xfd]));
    const signature = nodeCrypto.sign(encoder.encode(`${head}.${body}`), key);

    expect(
      verifyJwt(`${head}.${body}.${encodeBase64Url(signature)}`, key, nodeCrypto, { now }),
    ).toBeNull();
  });

  it('структурные отказы — null без throw', () => {
    const cases: unknown[] = [
      undefined,
      null,
      42,
      {},
      '',
      'a',
      'a.b',
      'a.b.c.d',
      ' a.b.c ',
      'a.b.c',
      `${segment({ alg: 'HS256' })}.${segment(basePayload)}.`,
    ];

    for (const token of cases) {
      expect(verifyJwt(token, key, nodeCrypto, { now })).toBeNull();
    }
  });

  it('padding и чужие символы в подписи — null', () => {
    const head = segment({ alg: 'HS256', typ: 'JWT' });
    const body = segment(basePayload);
    const signature = nodeCrypto.sign(encoder.encode(`${head}.${body}`), key);

    expect(
      verifyJwt(`${head}.${body}.${encodeBase64Url(signature)}=`, key, nodeCrypto, { now }),
    ).toBeNull();
    expect(verifyJwt(`${head}.${body}.ab+cd`, key, nodeCrypto, { now })).toBeNull();
  });

  it('createJwtAuth отдаёт AuthPort', () => {
    const auth = createJwtAuth({ key, crypto: nodeCrypto, now: () => now });
    const token = signJwt({ id: 'user-3', roles: ['user'] }, key, nodeCrypto, {
      expiresInSeconds: 60,
      now,
    });

    expect(auth.verify(token)).toEqual({ id: 'user-3', roles: ['user'] });
    expect(auth.verify('мусор')).toBeNull();
  });

  it('issuer и audience проверяются только при заданных опциях', () => {
    const token = signJwt({ id: 'user-1' }, key, nodeCrypto, {
      expiresInSeconds: 60,
      now,
      issuer: 'https://issuer.example',
      audience: 'angarika-api',
    });

    expect(verifyJwt(token, key, nodeCrypto, { now })).toEqual({ id: 'user-1' });
    expect(
      verifyJwt(token, key, nodeCrypto, {
        now,
        issuer: 'https://issuer.example',
        audience: 'angarika-api',
      }),
    ).toEqual({ id: 'user-1' });
    expect(verifyJwt(token, key, nodeCrypto, { now, issuer: 'https://other.example' })).toBeNull();
    expect(verifyJwt(token, key, nodeCrypto, { now, audience: 'other-api' })).toBeNull();
  });

  it('nbf: будущий токен отклоняется, прошлый принимается, мусор — null', () => {
    const header = { alg: 'HS256', typ: 'JWT' };
    const seconds = Math.floor(now / 1000);

    const future = forge(header, { ...basePayload, nbf: seconds + 60 });
    expect(verifyJwt(future, key, nodeCrypto, { now })).toBeNull();

    const past = forge(header, { ...basePayload, nbf: seconds - 60 });
    expect(verifyJwt(past, key, nodeCrypto, { now })).toEqual({
      id: 'user-1',
      roles: ['admin'],
    });

    const garbage = forge(header, { ...basePayload, nbf: 'soon' });
    expect(verifyJwt(garbage, key, nodeCrypto, { now })).toBeNull();
  });

  it('crit отклоняется: расширений JWT нет', () => {
    const token = forge(
      { alg: 'HS256', typ: 'JWT', crit: ['exp'] },
      { ...basePayload, exp: Math.floor(now / 1000) + 60 },
    );

    expect(verifyJwt(token, key, nodeCrypto, { now })).toBeNull();
  });

  it('leeway принимает небольшой clock skew и не спасает сильно просроченный', () => {
    const exp = Math.floor(now / 1000);
    const token = forge({ alg: 'HS256', typ: 'JWT' }, { sub: 'user-1', exp: exp - 10 });

    expect(verifyJwt(token, key, nodeCrypto, { now })).toBeNull();
    expect(verifyJwt(token, key, nodeCrypto, { now, leewaySeconds: 30 })).toEqual({
      id: 'user-1',
    });

    const old = forge({ alg: 'HS256', typ: 'JWT' }, { sub: 'user-1', exp: exp - 40 });
    expect(verifyJwt(old, key, nodeCrypto, { now, leewaySeconds: 30 })).toBeNull();
  });

  it('expiresInSeconds и leewaySeconds валидируются', () => {
    expect(() => signJwt({ id: 'u' }, key, nodeCrypto, { expiresInSeconds: 0, now })).toThrow(
      RangeError,
    );
    expect(() => signJwt({ id: 'u' }, key, nodeCrypto, { expiresInSeconds: -1, now })).toThrow(
      RangeError,
    );
    expect(() => signJwt({ id: 'u' }, key, nodeCrypto, { expiresInSeconds: 1.5, now })).toThrow(
      RangeError,
    );

    const token = signJwt({ id: 'u' }, key, nodeCrypto, { expiresInSeconds: 60, now });
    expect(() => verifyJwt(token, key, nodeCrypto, { now, leewaySeconds: -1 })).toThrow(RangeError);
  });

  it('невалидный leeway отвергается до разбора токена', () => {
    expect(() => verifyJwt('not-a-token', key, nodeCrypto, { leewaySeconds: -1 })).toThrow(
      RangeError,
    );
  });

  it('exp = MAX_SAFE_INTEGER с leeway не переполняет сравнение', () => {
    const token = forge(
      { alg: 'HS256', typ: 'JWT' },
      { sub: 'user-1', exp: Number.MAX_SAFE_INTEGER },
    );

    expect(verifyJwt(token, key, nodeCrypto, { now, leewaySeconds: 10 })).toEqual({
      id: 'user-1',
    });
  });

  it('createJwtAuth отвергает невалидный leeway на старте', () => {
    expect(() => createJwtAuth({ key, crypto: nodeCrypto, leewaySeconds: -1 })).toThrow(RangeError);
  });

  it('createJwtAuth передаёт issuer/audience/leeway', () => {
    const token = signJwt({ id: 'user-4' }, key, nodeCrypto, {
      expiresInSeconds: 60,
      now,
      issuer: 'issuer-a',
      audience: 'aud-a',
    });
    const auth = createJwtAuth({
      key,
      crypto: nodeCrypto,
      now: () => now,
      issuer: 'issuer-a',
      audience: 'aud-a',
    });

    expect(auth.verify(token)).toEqual({ id: 'user-4' });
    expect(
      createJwtAuth({ key, crypto: nodeCrypto, now: () => now, audience: 'aud-b' }).verify(token),
    ).toBeNull();
  });
});

describe('createJwtAuth: длина ключа', () => {
  it('отклоняет пустой и короткий ключ', () => {
    expect(() => createJwtAuth({ key: new Uint8Array(), crypto: nodeCrypto })).toThrow(RangeError);
    expect(() => createJwtAuth({ key: new Uint8Array(31), crypto: nodeCrypto })).toThrow(/32/);
  });
});
