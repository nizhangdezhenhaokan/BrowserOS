These public test-only self-signed credentials are used for local TLS hostname
verification. Never use this private key outside tests. The certificate covers
`expert.test`, deliberately excludes `wrong.test`, and is trusted only by the
individual test fetch call (the system trust store is not modified).

Regenerate with:

```sh
openssl req -x509 -newkey rsa:2048 -nodes -keyout test-key.pem -out test-cert.pem -days 3650 -subj '/CN=expert.test' -addext 'subjectAltName=DNS:expert.test'
```
