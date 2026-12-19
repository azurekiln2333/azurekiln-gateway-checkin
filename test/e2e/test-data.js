// Synthetic identities only. These credentials are accepted solely by the loopback mock.
export const APP_URL = "http://127.0.0.1:8876";
export const UPSTREAMS = {
  sub2api: { url: "http://127.0.0.1:8877", name: "Sub2API 测试站" },
  newapi: { url: "http://127.0.0.1:8878", name: "New API 测试站" },
};
export const PASSWORD = "e2e-only-password";
// Public RFC 6238 example seed; never use it for a real account.
export const TOTP_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
export const USERS = {
  sub2api: [
    { id: 42, username: "alice", email: "alice@example.test" },
    { id: 43, username: "bob", email: "bob@example.test" },
  ],
  newapi: [
    { id: 7, username: "alice", email: "alice@newapi.example.test" },
    { id: 8, username: "bob", email: "bob@newapi.example.test" },
    { id: 9, username: "carol", email: "carol@newapi.example.test" },
  ],
};
