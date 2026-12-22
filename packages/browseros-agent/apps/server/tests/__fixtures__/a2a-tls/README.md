These public test-only self-signed credentials are used for local TLS hostname
verification. Never use this private key outside tests. The certificate covers
`expert.test`, deliberately excludes `wrong.test`, and is trusted only by the
individual test fetch call. The second certificate covers the loopback IP
and localhost for compiled Native Host tests. Only the isolated test child
receives this extra CA through `NODE_EXTRA_CA_CERTS`. Neither fixture changes
the system trust store.

Regenerate with:

```sh
openssl req -x509 -newkey rsa:2048 -nodes -keyout test-key.pem -out test-cert.pem -days 3650 -subj '/CN=expert.test' -addext 'subjectAltName=DNS:expert.test'
openssl req -x509 -key test-key.pem -out test-loopback-cert.pem -days 3650 -subj '/CN=localhost' -addext 'subjectAltName=IP:127.0.0.1,DNS:localhost'
```
