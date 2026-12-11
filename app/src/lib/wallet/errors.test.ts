import { describe, expect, it } from "vitest";
import { walletError } from "./errors";

describe("walletError", () => {
  it("tells a Player their fee moved, in plain words", () => {
    expect(walletError(new Error("Error Message: the fee is above the maximum the Player signed."))).toBe("The fee changed while you were looking. Check the new fee and try again.");
    expect(walletError(new Error("Error Message: the Player would receive less than the minimum they signed."))).toBe("The fee changed while you were looking. Check the new fee and try again.");
  });
  it("says so when no Tournament is running yet", () => {
    expect(walletError(new Error("Error Message: no Tournament is running."))).toBe("A new Tournament is starting. Try again in a moment.");
  });
  it("passes cancelling in the wallet through the shared plain errors", () => {
    expect(walletError(new Error("User rejected the request"))).toBe("You cancelled the request in your wallet.");
  });
});
