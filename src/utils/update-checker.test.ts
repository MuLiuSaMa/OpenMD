import { afterEach, describe, expect, it, vi } from "vitest";

import { compareVersions, fetchLatestRelease } from "./update-checker";

describe("compareVersions", () => {
  it("returns true when latest is newer across major, minor, or patch", () => {
    expect(compareVersions("1.0.6", "v1.0.7")).toBe(true);
    expect(compareVersions("v1.2.0", "1.3.0")).toBe(true);
    expect(compareVersions("1.9.9", "2.0.0")).toBe(true);
    expect(compareVersions("1.0", "1.0.1")).toBe(true);
  });

  it("returns false when versions are equal or latest is older", () => {
    expect(compareVersions("1.0.6", "1.0.6")).toBe(false);
    expect(compareVersions("v1.0.6", "1.0.6")).toBe(false);
    expect(compareVersions("1.0.0", "1.0")).toBe(false);
    expect(compareVersions("1.2.0", "1.1.9")).toBe(false);
    expect(compareVersions("2.0.0", "1.9.9")).toBe(false);
  });
});

describe("fetchLatestRelease", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns release metadata with synthesized GitCode tag URL", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        tag_name: "v1.0.7",
        name: "Release 1.0.7",
        body: "Bug fixes",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const release = await fetchLatestRelease();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(release).toEqual({
      tag_name: "v1.0.7",
      name: "Release 1.0.7",
      body: "Bug fixes",
      html_url: "https://gitcode.com/MuLiuSaMa/OpenMD/releases/tag/v1.0.7",
    });
  });

  it("returns null on non-ok HTTP responses or network failures", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
    expect(await fetchLatestRelease()).toBeNull();

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await fetchLatestRelease()).toBeNull();
  });
});
