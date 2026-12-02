import { describe, expect, it } from "vitest";
import { findBadApiPathInterpolations } from "../../../../scripts/check-api-paths.mjs";

/**
 * The guard that would have caught #93 must itself stay working: an `apiPaths` helper interpolated without being
 * called is the exact shape of the bug.
 */
describe("check-api-paths guard (#93)", () => {
  it("flags an un-called apiPaths helper", () => {
    const source = ['const url = `${apiPaths.activityLive}?status=ONLINE&limit=100`;'].join("\n");
    const findings = findBadApiPathInterpolations(source, "fixture.ts");
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ file: "fixture.ts", line: 1, name: "activityLive" });
  });

  it("accepts the called form", () => {
    const source = [
      'const a = apiPaths.activityLive("?status=ONLINE&limit=100");',
      'const b = `${apiPaths.agent(id)}/tasks`;',
      'const c = "/api/v1/me";',
    ].join("\n");
    expect(findBadApiPathInterpolations(source, "fixture.ts")).toEqual([]);
  });

  it("finds nothing in the real dashboard sources", async () => {
    const { check } = await import("../../../../scripts/check-api-paths.mjs");
    await expect(check(["apps/dashboard/src"])).resolves.toEqual([]);
  });
});
