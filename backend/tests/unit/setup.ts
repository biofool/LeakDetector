// Unit-test environment only — no database or network services.
process.env.PROXY_SHARED_SECRET = 'test-proxy-secret';
process.env.PUBLIC_BASE_URL = 'http://127.0.0.1:5173';
process.env.API_PUBLIC_URL = 'http://127.0.0.1:8080';
