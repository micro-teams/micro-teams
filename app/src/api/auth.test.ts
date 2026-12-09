/*
 * The refresh cookie rotates, so a refresh is never sent twice at once; a refresh whose answer
 * never comes gives up, and the next is a new one; an access token says when it expires.
 *
 * Run with `npm test`. fetch is a fake that counts the refreshes it is asked for.
 */
import { expiresAt, refresh } from "./auth";

test("refreshes asked for together are one request, and the next is a new one", async () => {
  let calls = 0;
  const answer = { code: 200, data: { user: { id: 1, username: "a", nickname: "a" }, accessToken: "t" } };
  globalThis.fetch = jest.fn(async () => {
    calls += 1;
    return new Response(JSON.stringify(answer), { status: 200 });
  }) as unknown as typeof fetch;
  const [a, b] = await Promise.all([refresh("https://x"), refresh("https://x")]);
  expect(calls).toBe(1);
  expect(a).toBe(b);
  await refresh("https://x");
  expect(calls).toBe(2);
});

test("a refresh whose answer never comes gives up after 15 s, and the next is sent again", async () => {
  jest.useFakeTimers();
  let calls = 0;
  globalThis.fetch = jest.fn((_url: string, init: RequestInit) => {
    calls += 1;
    return new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
  }) as unknown as typeof fetch;
  const first = refresh("https://lost");
  const failed = expect(first).rejects.toThrow("aborted");
  jest.advanceTimersByTime(15_000);
  await failed;
  void refresh("https://lost").catch(() => undefined);
  expect(calls).toBe(2);
  jest.advanceTimersByTime(15_000);
  jest.useRealTimers();
});

test("an access token says when it expires, as cheese-auth signs it", () => {
  const body = btoa(JSON.stringify({ payload: { authorization: {}, signedAt: 1, validUntil: 900_001 }, iat: 0 }));
  const token = `e30.${body.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.sig`;
  expect(expiresAt(token)).toBe(900_001);
  expect(expiresAt("not a token")).toBeNull();
});
