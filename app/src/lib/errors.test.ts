import { describe, expect, it } from "vitest";
import { BUSY, RETRY, UNCONFIRMED, plainError } from "./errors";

describe("plainError", () => {
  it("keeps the program's own message", () => {
    expect(plainError(new Error("failed\nProgram log: AnchorError ... Error Message: The Queue window has closed."))).toBe("The Queue window has closed");
  });
  it("hides signatures, logs and rollup steps", () => {
    expect(plainError(new Error(`create_match failed ${"5".repeat(64)}: {"InstructionError":[0,{"Custom":6001}]}`))).toBe(RETRY);
    expect(plainError(new Error("tee tx failed abc: {}"))).toBe(RETRY);
    expect(plainError(new Error("base tx failed Custom 0"))).toBe(RETRY);
    expect(plainError(new Error("the table has not been committed back to the base layer yet"))).toBe(RETRY);
  });
  it("turns rate limits and timeouts into a busy line", () => {
    expect(plainError(new Error("429 Too Many Requests"))).toBe(BUSY);
    expect(plainError(new Error('429 : {"jsonrpc":"2.0","error":{"code": 429, "message":"Too many requests for a specific RPC call"}, "id": "x" }'))).toBe(BUSY);
  });
  it("turns 5xx and dropped connections into the busy line", () => {
    for (const m of ["503 Service Unavailable", "502 Bad Gateway", "504 Gateway Timeout", "read ECONNRESET", "getaddrinfo ENOTFOUND rpc.example.com"]) expect(plainError(new Error(m))).toBe(BUSY);
  });
  it("never tells the Player to retry a send that may still land", () => {
    expect(plainError(new Error("Transaction was not confirmed in 30.00 seconds"))).toBe(UNCONFIRMED);
    expect(plainError(new Error("base tx not confirmed 5abc"))).toBe(UNCONFIRMED);
    expect(plainError(new Error("Simulation failed. \nMessage: custom program error: 0x1771"))).toBe(RETRY);
  });
  it("names a wallet rejection", () => {
    expect(plainError(Object.assign(new Error("x"), { code: 4001 }))).toBe("You cancelled the request in your wallet.");
  });
  it("keeps our own sentences", () => {
    expect(plainError(new Error("Your opponent is still playing."))).toBe("Your opponent is still playing.");
  });
});

describe("game and Tournament messages", () => {
  it("translates named Anchor logs before passing through technical wording", () => {
    expect(plainError("Error Code: NotUntabled. Error Message: That Match is not a joined Match without a table.")).toMatch(/waiting for a table/);
    expect(plainError("Error Code: KycExpired.")).toMatch(/ID check/);
  });
  it("uses the program address for bare numbers and does not guess without one", () => {
    expect(plainError("Program TS3iowavNFV2pMUrHcbmGNC9SW2Vv54i52DqjKebYKH failed: custom program error: 6027")).toMatch(/operator/);
    expect(plainError("custom program error: 6027")).toBe(RETRY);
  });
});
