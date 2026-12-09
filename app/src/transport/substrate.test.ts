import type { ClientEvent } from "@micro-teams/multipath";
import { Substrate } from "./substrate";

// A stand-in for the MultiPath client: live(ms) answers what the test says, and records how long
// each caller was willing to wait.
const fake = {
  onEvent: null as ((e: ClientEvent) => void) | null,
  waits: [] as number[],
  liveAnswer: false,
  opened: [] as string[],
};

jest.mock("@micro-teams/multipath", () => ({
  Client: class {
    constructor(opts: { onEvent: (e: ClientEvent) => void }) {
      fake.onEvent = opts.onEvent;
    }
    resumed() {
      return false;
    }
    live(ms: number) {
      fake.waits.push(ms);
      return Promise.resolve(fake.liveAnswer);
    }
    openWebSocket(path: string) {
      fake.opened.push(path);
      return Promise.resolve({ send() {}, close() {} });
    }
  },
  createLineRouter: () => ({ fetch: () => Promise.resolve(new Response("")) }),
}));
jest.mock("../platform/lineSockets", () => ({ lineSockets: {} }));
jest.mock("../platform/storage", () => ({ storage: { getJson: async () => null, setJson: async () => {} } }));

const direct: string[] = [];
(globalThis as { WebSocket: unknown }).WebSocket = class {
  constructor(url: string) {
    direct.push(url);
  }
  close() {}
};

let now = 1_000_000;
jest.spyOn(Date, "now").mockImplementation(() => now);

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  fake.waits = [];
  fake.opened = [];
  direct.length = 0;
  fake.liveAnswer = false;
});

test("with no line ever up, a socket after the start's window goes to the network at once", async () => {
  const s = new Substrate("https://teams.example", true);
  now += 10_000;
  s.openSocket("/mt/updates?token=t");
  await settle();
  expect(fake.waits).toEqual([0]);
  expect(direct).toEqual(["wss://teams.example/mt/updates?token=t"]);
});

test("once the lines have worked, a socket waits for a session being redialled instead of the network", async () => {
  const s = new Substrate("https://teams.example", true);
  fake.onEvent!({ type: "line", session: "a", index: 0, id: "origin", up: true, reason: "" });
  now += 60_000;
  fake.liveAnswer = true; // the redialled session comes back within the wait
  s.openSocket("/mt/machine/screen/s1?token=t");
  await settle();
  expect(fake.waits).toEqual([3000]);
  expect(fake.opened).toEqual(["/mt/machine/screen/s1?token=t"]);
  expect(direct).toEqual([]);
});

test("a wait that runs out goes to the network, and the next request does not wait until a line is up", async () => {
  const s = new Substrate("https://teams.example", true);
  fake.onEvent!({ type: "line", session: "a", index: 0, id: "origin", up: true, reason: "" });
  now += 60_000;
  s.openSocket("/mt/updates?token=t");
  await settle();
  s.openSocket("/mt/updates?token=t");
  await settle();
  expect(fake.waits).toEqual([3000, 0]);
  expect(direct.length).toBe(2);

  fake.onEvent!({ type: "line", session: "a", index: 0, id: "origin", up: true, reason: "" });
  fake.liveAnswer = true;
  s.openSocket("/mt/updates?token=t");
  await settle();
  expect(fake.waits).toEqual([3000, 0, 3000]);
  expect(fake.opened.length).toBe(1);
});

test("a fetch waits for a session being redialled before the router decides", async () => {
  const s = new Substrate("https://teams.example", true);
  fake.onEvent!({ type: "line", session: "a", index: 0, id: "origin", up: true, reason: "" });
  now += 60_000;
  fake.liveAnswer = true;
  await s.fetch("https://teams.example/mt/chat");
  expect(fake.waits).toEqual([3000]);
});
