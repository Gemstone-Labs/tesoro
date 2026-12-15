import { afterEach, describe, expect, it, vi } from "vitest";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/server/history/db", () => ({ supabaseRpc: rpc }));
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

const account = "11111111111111111111111111111111";
const get = async (key: string) => {
  const { GET } = await import("./route");
  return GET(new Request(`http://localhost/api/passport/${key}`), { params: Promise.resolve({ account: key }) });
};

describe("Passport route", () => {
  it("refuses an address that is not an Account key", async () => {
    expect((await get("not-a-key")).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("reads only the Games this environment shows", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_HIDDEN_GAMES", "vanguard");
    rpc.mockResolvedValue({ account });
    expect((await get(account)).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("player_passport", { p_account: account, p_games: ["block-puzzle", "holdem", "trading-duel"] });
  });

  it("answers 503 when the history cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockRejectedValue(new Error("down"));
    expect((await get(account)).status).toBe(503);
  });
});
