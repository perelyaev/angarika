# Test-only TLS fixtures

`key.pem` и `cert.pem` — самоподписанный сертификат и **зашифрованный**
RSA-ключ исключительно для тестов SMTP (`smtp.test.ts`, passphrase `test`).
Они не используются в рантайме и не попадают в npm-пакет: `package.json`
публикует только `dist` и `README.md`.

Не заменять на production-ключи и не использовать вне тестов.
